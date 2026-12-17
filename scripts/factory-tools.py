#!/usr/bin/env python3
"""Private, run-scoped MCP tools for the factory's three native agent sessions."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


class FactoryError(Exception):
    pass


def git(path, *args, timeout=45):
    # Each invocation is pinned to the caller's checkout. Never run a repo hook.
    command = ["git", "-c", "core.hooksPath=" + os.devnull, "-c", "commit.gpgSign=false",
               "-C", str(path), *args]
    result = subprocess.run(command, capture_output=True, timeout=timeout)
    if result.returncode:
        raise FactoryError("Git could not complete " + args[0] + " in the task checkout.")
    return result.stdout.decode("utf-8", errors="replace").rstrip("\n")


def save(path, data):
    temp = path.with_suffix(".tmp-" + str(os.getpid()))
    with temp.open("x", encoding="utf8") as out:
        json.dump(data, out, ensure_ascii=False)
    os.replace(temp, path)


def bridge(s, tool, **args):
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "crossthreads_" + tool, "arguments": args}}
    proc = subprocess.run([s["mcp"]], input=json.dumps(call) + "\n", cwd=s["project"],
                          capture_output=True, text=True, timeout=90)
    if proc.returncode:
        raise FactoryError("The local Crossthreads MCP bridge exited.")
    res = json.loads(proc.stdout)["result"]
    text = res["content"][0]["text"]
    if res.get("isError") or text.startswith(("Error:", "Refused:")):
        raise FactoryError("The local bridge declined " + tool + ".")
    return text


def stage_and_commit(s):
    work = Path(s["tree"])
    if git(work, "symbolic-ref", "--short", "HEAD") != "ct/" + s["task"]:
        raise FactoryError("Task branch changed.")
    if git(work, "rev-parse", "HEAD") != s["base"]:
        raise FactoryError("Unexpected task revision. Inspect it before starting a new run.")
    if not git(work, "status", "--porcelain"):
        raise FactoryError("The worker produced no file changes.")
    git(work, "add", "--all", "--", ".")
    git(work, "diff", "--cached", "--check")
    git(work, "commit", "-m", s["title"])
    return git(work, "rev-parse", "HEAD")


def inspect_commit(s, path, start):
    work, head = s["tree"], s["head"]
    if git(work, "rev-parse", "HEAD") != head:
        raise FactoryError("The reviewed revision changed.")
    if not path:
        return git(work, "diff", "--no-ext-diff", "--stat", s["base"], head)[:24000]
    if not isinstance(path, str) or len(path) > 512 or path.startswith(("/", "-")) or ".." in Path(path).parts:
        raise FactoryError("Choose a relative repository file path.")
    text = git(work, "--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv",
               s["base"], head, "--", path)
    if not isinstance(start, int) or start < 0:
        raise FactoryError("Use a nonnegative character offset.")
    return text[start:start + 28000] or "(no further diff)"


def tool_schema(name, description, fields=(), optional=()):
    props = {k: {"type": "integer" if k == "offset" else "string"} for k in fields}
    return {"name": name, "description": description,
            "inputSchema": {"type": "object", "properties": props,
                            "required": [k for k in fields if k not in optional], "additionalProperties": False}}


TOOLS = {
    "plan": [tool_schema("crossthreads_handoff", "Delegate this run's implementation to the assigned Codex in its project room.", ("question","context"))],
    "worker": [tool_schema("crossthreads_room_wait", "Read your assigned implementation task."),
               tool_schema("commit_task", "Check, commit and record the implementation on this task's local branch. Submit only after verifying your changes.", ("result",))],
    "review": [tool_schema("crossthreads_room_wait", "Read your assigned commit-pinned review request."),
               tool_schema("inspect_commit", "Show the task's diff summary or a file's exact committed diff. Set offset to read the next portion.", ("path","offset"), ("path","offset")),
               tool_schema("submit_review", "Post an independent decision for the exact reviewed commit. Decision is APPROVE or REQUEST_CHANGES.", ("decision","evidence"))],
    "collect": [tool_schema("crossthreads_handoff_result", "Collect your assigned worker's result by ID."),
                tool_schema("acknowledge", "Post the verified worker result and review decision to the human in the project room.", ("text",))],
    "publish": [tool_schema("publish_reviewed_draft", "Publish the approved task revision as a draft through the fixed checks, repository and base chosen for this run.")],
}


VOICE_TOOLS = {
    "worker": [
        tool_schema("wait_voice_turn", "After committing, wait for the next human consultation turn on this task. Call again on WAIT; exit only on RETURN or END."),
        tool_schema("answer_voice_turn", "Answer the pending human question about this task, using its exact question ID.", ("id","text")),
    ],
    "handback": [
        tool_schema("read_voice_handoff", "Read this task's worker result, consultation and return request."),
        tool_schema("acknowledge_voice_return", "Reply to the human as the original lead before starting review.", ("text",)),
    ],
}

LEAD_PHASES = ("plan", "collect", "publish", "handback")


def phase_tools(phase, voice_enabled):
    if phase == "plan" and voice_enabled:
        return [tool_schema("crossthreads_handoff",
                            "Delegate the brief to the worker. Include your own natural greeting for the human "
                            "confirming the specific request and who will implement it.",
                            ("question","context","greeting"))]
    return TOOLS.get(phase, []) + (VOICE_TOOLS.get(phase, []) if voice_enabled else [])


def inventory(phase, voice_enabled=False):
    # Resumed Claude turns share their initial MCP schema; execution is phase-specific.
    if phase in LEAD_PHASES:
        return [tool for stage in LEAD_PHASES for tool in phase_tools(stage, voice_enabled)]
    return phase_tools(phase, voice_enabled)


def voice_entries(path, s):
    inbox = path.with_name("voice-inbox.jsonl")
    try:
        with inbox.open("rb") as file:
            raw = file.read(256 * 1024 + 1)
    except FileNotFoundError:
        return []
    if len(raw) > 256 * 1024:
        raise FactoryError("The consultation inbox exceeds its size limit.")
    done = {item["id"] for item in s.get("voice_history", [])}
    result = []
    for line in raw.splitlines():
        try:
            entry = json.loads(line)
        except (ValueError,UnicodeError):
            continue
        if not isinstance(entry, dict) or any(entry.get(k) != s[k] for k in ("room","run","task")):
            continue
        received = entry.get("submitted_at")
        if received is not None and (not isinstance(received,(int,float)) or received > s["voice_until"]):
            continue
        key, action, text = entry.get("id"), entry.get("action"), entry.get("text")
        if (not isinstance(key, str) or not key or len(key)>128 or key in done
                or action not in ("ask","return") or not isinstance(text,str) or len(text)>8000
                or (action == "ask" and not text.strip())):
            continue
        result.append({"id":key,"action":action,"text":text})
        done.add(key)
    return result


def wait_voice_turn(path, s):
    if not s.get("head"):
        raise FactoryError("Commit the task before opening its consultation.")
    now = int(time.time())
    if s.get("voice_phase") in (None, "waiting_worker"):
        s.update(voice_phase="worker", voice_until=now+180, voice_limit=now+600)
        save(path, s)
    if s["voice_phase"] != "worker":
        return "END: the consultation has closed."
    end_poll = time.monotonic() + 16
    while True:
        entries = voice_entries(path, s)
        if entries:
            entry = entries[0]
            if entry["action"] == "return":
                s.update(voice_phase="returning", voice_return=entry["text"])
                save(path,s)
                return "RETURN: the human has handed this task back to the lead. Finish your turn now."
            if len(s.get("voice_history",[])) >= 8:
                raise FactoryError("This consultation has used all eight questions.")
            return "QUESTION " + json.dumps(entry, ensure_ascii=False) + "\nReply using answer_voice_turn, then call wait_voice_turn again."
        if time.time() >= s["voice_until"]:
            s.update(voice_phase="expired", voice_end_reason="The consultation time limit was reached.")
            save(path, s)
            return "END: consultation time elapsed; finish your turn."
        if time.monotonic() >= end_poll:
            return "WAIT: no human turn yet. Call wait_voice_turn again."
        time.sleep(.25)


def call_tool(path, phase, name, args):
    s = json.loads(path.read_text())
    room = s["room"]
    if name not in [t["name"] for t in phase_tools(phase, s.get("voice_enabled", False))]:
        raise FactoryError("Tool is unavailable in this phase.")
    if name == "wait_voice_turn":
        return wait_voice_turn(path, s)
    if name == "answer_voice_turn":
        if s.get("voice_phase") != "worker":
            raise FactoryError("The consultation is closed.")
        history = s.setdefault("voice_history", [])
        if any(entry["id"] == args["id"] for entry in history):
            return "Answer already delivered. Call wait_voice_turn."
        entries = voice_entries(path, s)
        if not entries or entries[0]["action"] != "ask" or entries[0]["id"] != args["id"] or len(history)>=8:
            raise FactoryError("Answer the currently pending question for this task.")
        answer = args["text"].strip()
        if not 1 <= len(answer) <= 3000:
            raise FactoryError("Use a concise answer up to 3000 characters.")
        bridge(s,"room_send",room=room,me=s["worker"],to="human",wait=False,text=f"[{s['task']}] {answer}")
        history.append({"id":args["id"],"question":entries[0]["text"],"answer":answer})
        s["voice_until"] = min(int(time.time()) + 180, s["voice_limit"])
        save(path,s)
        return "Answer delivered. Call wait_voice_turn again."
    if name in ("read_voice_handoff","acknowledge_voice_return"):
        if s.get("voice_phase") not in ("returning","expired","returned"):
            raise FactoryError("The worker still holds the consultation.")
        if name == "read_voice_handoff":
            return json.dumps({"task":s["task"],"worker":s["worker"],"result":s["result"],
                               "conversation":s.get("voice_history",[]),"return":s.get("voice_return",""),
                               "end_reason":s.get("voice_end_reason","")},ensure_ascii=False)
        if s.get("voice_lead_replied"):
            return "You already replied to the human."
        reply = args["text"].strip()
        if not 1 <= len(reply) <= 3000:
            raise FactoryError("Write a concise response up to 3000 characters.")
        bridge(s,"room_send",room=room,me=s["lead"],to="human",wait=False,text=f"[{s['task']}] {reply}")
        s["voice_lead_replied"] = True
        if s["voice_phase"] == "returning":
            s["voice_phase"] = "returned"
        save(path,s)
        return "Your reply was posted. Finish this turn so independent review can begin."
    if name == "crossthreads_handoff":
        if s.get("task"):
            return "Already assigned " + s["task"]
        question = args["question"].strip()
        if not 1 <= len(question) <= 200 or len(args["context"]) > 8000:
            raise FactoryError("Use a title of 1–200 characters and context up to 8000.")
        if s.get("voice_greeting_required"):
            greeting = args.get("greeting")
            if not isinstance(greeting,str) or not 1 <= len(greeting.strip().encode()) <= 1200:
                raise FactoryError("Write the human a brief spoken greeting acknowledging this request (up to 1200 bytes).")
            # Persist the lead's own words before dispatch. An interrupted handoff
            # can then recover its task ID and deliver exactly the same greeting.
            s["voice_greeting"] = greeting.strip()
            save(path,s)
        text = bridge(s, "handoff", room=room, me=s["lead"], to=s["worker"], question=question, context=args["context"])
        match = re.search(r"\btk_[a-f0-9]+\b", text)
        if not match:
            raise FactoryError("The bridge did not return a task ID.")
        s.update(task=match.group(),title=question)
    elif name == "crossthreads_room_wait":
        return bridge(s, "room_wait", room=room, me=s["worker" if phase == "worker" else "reviewer"], timeout=1)
    elif name == "commit_task":
        if s.get("head"):
            return "Committed " + s["head"]
        summary = args["result"].strip()
        if not 1 <= len(summary) <= 3500:
            raise FactoryError("Describe the change and verification in 1–3500 characters.")
        head = stage_and_commit(s)
        s.update(head=head, result=summary + "\nCommit " + head)
        if s.get("voice_enabled"):
            s["voice_phase"] = "waiting_worker"
        save(path, s)
        text = bridge(s, "task", room=room, me=s["worker"], id=s["task"], status="done", result=s["result"])
    elif name == "inspect_commit":
        return inspect_commit(s, args.get("path"), args.get("offset", 0))
    elif name == "submit_review":
        decision = args["decision"].strip().upper()
        why = args["evidence"].strip()
        if decision not in {"APPROVE","REQUEST_CHANGES"} or not 1 <= len(why) <= 3200:
            raise FactoryError("Supply an exact decision and a concise evidence summary.")
        text = bridge(s, "room_send", room=room, me=s["reviewer"], to="human", wait=False,
                      text=f"{decision} {s['review']} {s['head']} {s['task']}\n{why}")
    elif name == "crossthreads_handoff_result":
        text = bridge(s, "handoff_result", room=room, me=s["lead"], id=s["task"], timeout=3)
        if s["head"] not in text or "[done]" not in text:
            raise FactoryError("The handoff is still pending or has an unexpected revision.")
        s["collected"] = True
        text += "\nCommit-pinned independent review: " + s["verdict"] + "\n" + s["review_text"]
    elif name == "acknowledge":
        if not s.get("collected"):
            raise FactoryError("Collect the actual handoff result first.")
        msg = args["text"].strip()
        text = bridge(s, "room_send", room=room, me=s["lead"], to="human", wait=False,
                      text=f"[{s['task']}] {msg[:3200]}")
        s["acknowledged"] = True
    elif name == "publish_reviewed_draft":
        if s.get("url"):
            return s["url"]
        if not (s["publish"] and s.get("acknowledged") and s.get("verdict") == "approved"):
            raise FactoryError("Publication requires explicit authorization, lead collection and pinned approval.")
        s["publication_attempts"] = s.get("publication_attempts", 0) + 1
        save(path, s)
        proc = subprocess.run(s["publisher"], capture_output=True, text=True, timeout=1800)
        if proc.returncode:
            # Native git/gh errors can include private remote URLs. Show a bounded category in the room.
            error = proc.stdout.lower()[-8000:]
            reason = "Check GitHub access and the approved task checkout."
            if "base branch" in error or "reviewed baseline" in error:
                reason = "The remote base branch no longer matches the approved baseline."
            elif "approval" in error or "review receipt" in error:
                reason = "Refresh the commit-pinned independent review."
            elif "check" in error or "markdown" in error:
                reason = "The publication checks did not pass for the approved revision."
            s["publication_error"] = reason
            save(path, s)
            raise FactoryError(reason)
        receipt = json.loads(proc.stdout.strip().splitlines()[-1])
        if (receipt.get("status") != "draft" or receipt.get("head") != s["head"] or
                receipt.get("review_id") != s["review"] or not isinstance(receipt.get("url"), str) or
                not re.fullmatch(r"https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/\d+", receipt["url"])):
            raise FactoryError("The publisher did not return a GitHub pull request receipt.")
        s["url"] = text = receipt["url"]
        s["checks"] = receipt.get("checks", [])
    else:
        raise FactoryError("Unknown tool.")
    save(path, s)
    if name == "commit_task" and s.get("voice_enabled"):
        return text + "\nLive consultation was requested. Stay in this session and call wait_voice_turn now."
    return text


def serve(path, phase):
    for line in sys.stdin:
        req = json.loads(line)
        if "id" not in req:
            continue
        method = req.get("method")
        if method == "initialize":
            result = {"protocolVersion": req["params"]["protocolVersion"], "capabilities": {"tools": {}},
                      "serverInfo": {"name": "crossthreads_factory", "version": "1"}}
        elif method == "tools/list":
            result = {"tools": inventory(phase, json.loads(path.read_text()).get("voice_enabled", False))}
        elif method == "tools/call":
            try:
                value = call_tool(path, phase, req["params"]["name"], req["params"].get("arguments", {}))
                result = {"content": [{"type": "text", "text": value}]}
            except (FactoryError, KeyError, ValueError, OSError, subprocess.SubprocessError) as exc:
                msg = str(exc) if isinstance(exc, FactoryError) else "Local tool failed. Check its inputs and the project connection."
                result = {"isError": True, "content": [{"type": "text", "text": msg}]}
        else:
            print(json.dumps({"jsonrpc":"2.0","id":req["id"],"error":{"code":-32601,"message":"Unknown method"}}),flush=True)
            continue
        print(json.dumps({"jsonrpc":"2.0","id":req["id"],"result":result}),flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    serve(Path(sys.argv[1]), sys.argv[2])
