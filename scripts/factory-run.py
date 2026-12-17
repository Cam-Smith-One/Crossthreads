#!/usr/bin/env python3
"""Run one explicit project brief with Claude Code, Codex and an independent Claude review."""
import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import socket
import subprocess
import sys
import tempfile
import uuid

HERE = Path(__file__).resolve().parent
TOOLS = HERE / "factory-tools.py"
module = runpy.run_path(str(TOOLS))
FactoryError, git, save, bridge = (module[k] for k in ("FactoryError","git","save","bridge"))


def require(condition, message):
    if not condition:
        raise FactoryError(message)


def rpc(op, **values):
    addr = os.environ.get("CROSSTHREADS_ADDR", "127.0.0.1:47100")
    host, port = addr.rsplit(":", 1)
    require(ipaddress.ip_address(host.strip("[]")).is_loopback, "Factory runs require a loopback daemon.")
    key = os.environ.get("CROSSTHREADS_LOCAL_KEY")
    if not key:
        key = Path(os.environ["CROSSTHREADS_LOCAL_KEY_FILE"]).read_text().strip()
    with socket.create_connection((host.strip("[]"), int(port)), timeout=40) as conn, conn.makefile("rwb") as stream:
        def send(data):
            stream.write(json.dumps(data).encode() + b"\n")
            stream.flush()
            return json.loads(stream.readline())
        require(send({"op":"hello","key":key}).get("ok"), "Local daemon authentication failed.")
        answer = send({"op":op, **values})
        if answer.get("type") == "error":
            raise FactoryError(answer.get("message","Local daemon request failed."))
        return answer


def progress(state, phase, message, **details):
    payload = {"phase":phase,"room":state.get("room"),"task":state.get("task"),"message":message,**details}
    print(json.dumps(payload, ensure_ascii=False), flush=True)
    if state.get("room"):
        try:
            bridge(state, "room_send", room=state["room"], me="factory-" + state["run"][:8], to="human",
                   wait=False, text=(f"[{state['task']}] " if state.get("task") else "") + message)
        except (FactoryError, OSError, subprocess.SubprocessError):
            pass  # The stdout milestone remains available if a room disconnects.


def load(path):
    return json.loads(path.read_text())


def client(path, phase, prompt, cwd):
    state = load(path)
    command = [sys.executable, "-I", "-B", str(TOOLS), str(path), phase]
    wire = {k:v for k,v in os.environ.items() if k in ("CROSSTHREADS_ADDR","CROSSTHREADS_LOCAL_KEY_FILE")}
    names = [spec["name"] for spec in module["inventory"](phase, state.get("voice_enabled",False))]
    if phase == "worker":
        cmd = ["codex","exec","--ignore-user-config","--ignore-rules","--ephemeral",
               "--skip-git-repo-check","-s","workspace-write","-C",str(cwd)]
        config = {"approval_policy":"never",f'projects.{json.dumps(str(cwd))}.trust_level':"trusted",
                  "mcp_servers.factory.command":command[0], "mcp_servers.factory.args":command[1:],
                  "mcp_servers.factory.enabled_tools":names,
                  "sandbox_workspace_write.network_access":False}
        for key,value in wire.items():
            config["mcp_servers.factory.env."+key]=value
        for name in names:
            config[f"mcp_servers.factory.tools.{name}.approval_mode"] = "approve"
        for key, value in config.items():
            cmd.extend(["-c",key + "=" + json.dumps(value)])
        if state.get("voice_enabled"):
            cmd += ["--json"]
        cmd += [prompt]
    else:
        server = "factory_lead" if phase in module["LEAD_PHASES"] else "factory_reviewer"
        cfg = path.parent / (phase + ".json")
        save(cfg, {"mcpServers": {server: {
            "command": command[0], "args": command[1:], "env": wire, "alwaysLoad": True,
        }}})

        cmd = ["claude","-p","--permission-mode","dontAsk","--disable-slash-commands",
               "--setting-sources","user","--strict-mcp-config","--settings",'{"disableAllHooks":true}',
               "--system-prompt-snapshot","off","--tools","","--mcp-config",str(cfg),
               "--allowedTools",",".join("mcp__"+server+"__"+n for n in names)]
        if phase in ("publish", "handback"):
            cmd += ["--verbose", "--output-format", "stream-json"]
        if phase == "plan":
            cmd += ["--session-id",state["session"]]
        elif phase in ("collect","publish","handback"):
            cmd += ["--resume",state["session"]]
        else:
            cmd += ["--no-session-persistence"]
        cmd += ["--",prompt]
    try:
        env = {**os.environ, "ENABLE_TOOL_SEARCH": "false"} if phase != "worker" else None
        with tempfile.TemporaryFile() as events:
            result = subprocess.run(cmd, cwd=cwd, stdin=subprocess.DEVNULL,
                                    stdout=events if phase in ("publish","handback") or (phase == "worker" and state.get("voice_enabled")) else subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, env=env,
                                    timeout=2100 if phase == "publish" else (1500 if phase == "worker" and state.get("voice_enabled") else 900))
            if phase == "publish":
                record_publication_call(path, events)
            elif phase in ("worker","handback") and state.get("voice_enabled"):
                record_voice_session(path, events, phase)
    except subprocess.TimeoutExpired:
        raise FactoryError(f"The {phase} session timed out. Its task and checkout are preserved.") from None
    require(result.returncode == 0,
            f"The {phase} session exited. Check the local agent’s sign-in and usage limits, then retry this run.")


def record_voice_session(path, events, phase):
    events.seek(0)
    for line in events:
        try:
            event = json.loads(line)
        except (UnicodeError,ValueError):
            continue
        worker = phase == "worker" and event.get("type") == "thread.started"
        lead = phase == "handback" and event.get("type") == "system" and event.get("subtype") == "init"
        if worker or lead:
            session_id = event.get("thread_id" if worker else "session_id")
            if isinstance(session_id,str) and 1 <= len(session_id) <= 128:
                state = load(path)
                if lead:
                    require(session_id == state["session"], "The lead did not resume its original session.")
                state["voice_worker_session" if worker else "voice_lead_session"] = session_id
                save(path,state)
            return


def record_publication_call(path, events):
    # Keep a small audit receipt without storing raw model output or tool arguments.
    expected = "mcp__factory_lead__publish_reviewed_draft"
    events.seek(0)
    seen = called = False
    session = None
    for line in events:
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        if event.get("type") == "system" and event.get("subtype") == "init":
            session = event.get("session_id")
            seen = expected in event.get("tools", [])
        elif event.get("type") == "assistant":
            called |= any(b.get("type") == "tool_use" and b.get("name") == expected
                          for b in event.get("message", {}).get("content", []) if isinstance(b, dict))
    state = load(path)
    state["publish_session_receipt"] = {"session": session, "tool": expected,
                                        "advertised": seen, "called": called}
    save(path, state)


def evidence(s, create=False):
    return rpc("task_changes",room=s["room"],id=s["task"],project=s["project"],create=create,open=False)


def deliver_lead_greeting(path, state):
    if not state.get("voice_greeting_required") or state.get("voice_lead_greeted"):
        return
    require(state.get("voice_greeting"), "The original lead did not provide a spoken acknowledgement.")
    text = f"[{state['task']}] {state['voice_greeting']}"
    # A process exit after room_send may leave the message durable before its
    # local receipt. Walk this exact task's pages looking for the original post.
    before = None
    while True:
        page = rpc("task_messages",room=state["room"],task_id=state["task"],before=before,limit=100)["messages"]
        if any(m.get("room")==state["room"] and not m.get("human") and not m.get("device")
               and m.get("author")==state["lead"] and m.get("to")=="human" and m.get("text")==text
               for m in page):
            break
        if len(page) < 100:
            bridge(state,"room_send",room=state["room"],me=state["lead"],to="human",wait=False,text=text)
            break
        oldest = min(m["id"] for m in page)
        require(before is None or oldest < before, "The task conversation could not be paged safely.")
        before = oldest
    state["voice_lead_greeted"] = True
    save(path,state)


def verify_task_checkout(state, actual):
    registered = actual.get("worktree")
    require(registered and actual.get("room") == state["room"]
            and actual.get("task", {}).get("id") == state["task"]
            and actual.get("branch") == "ct/" + state["task"]
            and actual.get("base") == state["start"],
            "The task checkout no longer matches the selected project, branch or revision.")
    if state.get("tree"):
        require(Path(registered).resolve(strict=True) == Path(state["tree"]).resolve(strict=True),
                "The registered task checkout moved. Check the workspace before resuming.")
    if state.get("head"):
        require(actual.get("head") == state["head"],
                "The task checkout moved after the worker recorded its commit.")


def aliases(opts):
    names = [getattr(opts,k).strip().lower() for k in ("lead","worker","reviewer")]
    require(all(1 <= len(n) <= 24 and all(c.isalnum() or c in "-_" for c in n) for n in names),
            "Agent aliases allow 1–24 letters, digits, hyphens or underscores.")
    require(len({n.casefold() for n in names}) == 3,"Choose three distinct agent aliases.")
    return [n+"-"+opts.run_id[:8] for n in names]


def run(opts, path):
    project = Path(opts.project).resolve(strict=True)
    require(Path(git(project,"rev-parse","--show-toplevel")).resolve()==project,"Select the root of a Git checkout.")
    require(re.fullmatch(r"[0-9a-f]{8,32}",opts.run_id),"Use an 8–32 digit lowercase hexadecimal run ID.")
    brief = Path(opts.request).read_text().strip()
    require(1 <= len(brief) <= 8000,"The brief must contain 1–8000 characters.")
    initial_head = git(project,"rev-parse","HEAD")
    if opts.expected_head:
        require(initial_head == opts.expected_head, "The selected checkout moved before the run started.")
    roles = aliases(opts)
    for name in ["claude","codex"]:
        require(shutil.which(name),f"Install and sign in to {name} locally.")
    mcp = os.environ.get("CROSSTHREADS_MCP_BIN") or shutil.which("ct-mcp")
    require(mcp and Path(mcp).is_file(),"Set CROSSTHREADS_MCP_BIN to the installed ct-mcp executable.")
    require(not opts.publish_draft or (opts.repo and opts.base),"Choose a GitHub repository and base branch to publish.")
    require(os.environ.get("CROSSTHREADS_LOCAL_KEY_FILE"),"Set the local daemon key file path.")
    voice_enabled = getattr(opts, "voice_handoff", False)
    identity = [str(project),brief,roles,opts.run_id,opts.repo,opts.base,opts.publish_draft]
    if voice_enabled:
        identity.append("voice-handoff")
    fingerprint = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    preflight = rpc("crew_session",project=str(project),tool="claude-code",lead="claude-code",
                    partner="codex",run_id=opts.run_id,goal=brief[:1000],launch=False)
    current_room = preflight["room"]
    if opts.repo:
        require(current_room == "github.com/" + opts.repo.lower(),
                "This checkout no longer belongs to the requested GitHub repository.")
    if path.exists():
        s=load(path)
        require(s["fingerprint"]==fingerprint,"This run ID was already used for a different request.")
        require(s["room"] == current_room,"The project checkout now belongs to another room.")
    else:
        s={"run":opts.run_id,"project":str(project),"room":current_room,"mcp":str(Path(mcp).resolve()),
           "lead":roles[0],"worker":roles[1],"reviewer":roles[2],"fingerprint":fingerprint,
           "start":initial_head,"publish":opts.publish_draft,"voice_enabled":voice_enabled,"voice_greeting_required":voice_enabled,"session":str(uuid.uuid4())}
        save(path,s)
    if s.get("finished"):
        print(json.dumps({"phase":"completed", "room":s["room"],"task":s["task"],"head":s["head"],"url":s.get("url")}),flush=True)
        return
    if not s.get("task"):
        progress(s,"planning",f"{s['lead']} is handing the implementation brief to {s['worker']}.")
        # Recover a durable handoff if the process exited before saving its ID.
        matches = [t for r in rpc("rooms")["rooms"] if r["room"]==s["room"] for t in r["tasks"]
                   if t["created_by"]==s["lead"] and t["owner"]==s["worker"]]
        require(len(matches)<=1,"Multiple tasks already use this run's aliases.")
        if matches:
            s.update(task=matches[0]["id"],title=matches[0]["title"]);save(path,s)
        else:
            s["session"]=str(uuid.uuid4());save(path,s)
            plan_prompt = ("You are the project lead. Use crossthreads_handoff exactly once to delegate the "
                           "user's brief to the assigned worker. Summarize it in a short question and preserve "
                           "the concrete requirements in context. No changes or publishing by you now.")
            if s.get("voice_greeting_required"):
                plan_prompt += (" You are speaking directly to the human on their call. In the greeting field, "
                                "acknowledge their actual request in one or two short sentences and explain what "
                                f"you are handing to {opts.worker}. Use ordinary spoken language. The human can "
                                "ask to speak to the worker when implementation is ready.")
            client(path,"plan",plan_prompt + "\nUser brief:\n" + brief,project)
            s=load(path)
    require(s.get("task"),"Claude did not create a task in the project room.")
    deliver_lead_greeting(path, s)
    if not s.get("tree"):
        require(git(project,"rev-parse","HEAD")==s["start"],"The selected checkout moved before task creation.")
        e=evidence(s,True)
        verify_task_checkout(s, e)
        s.update(tree=e["worktree"],base=e["base"]);save(path,s)
    else:
        verify_task_checkout(s, evidence(s))
    if not s.get("head"):
        progress(s,"working",f"{s['worker']} is implementing the brief in its own Git checkout.")
        worker_prompt = "Read crossthreads_room_wait for the assigned task. Implement only its explicit scope in this checkout. Use the shell to inspect files and run applicable local checks. Do not make a git commit yourself, push, publish or access unrelated files. When verified, use commit_task to commit and report what changed and which checks passed. If you cannot finish, leave the task open."
        if voice_enabled:
            worker_prompt += (" The human requested a live conversation with you after the commit. Stay in this same exec session. "
                              "Immediately call wait_voice_turn after commit_task. On QUESTION answer it conversationally using "
                              "answer_voice_turn with its ID, then wait again. On WAIT call wait_voice_turn again. Only finish "
                              "after RETURN or END. During this discussion explain the work you actually performed; do not modify "
                              "files or broaden this task. The independent review follows your handback.")
        client(path,"worker",worker_prompt,s["tree"])
        s=load(path)
    require(s.get("head"),"Codex did not produce a verified local commit. Inspect the task checkout.")
    e=evidence(s)
    require(e["head"]==s["head"] and e["base"]==s["base"] and not e["dirty"],"The task checkout changed during the run.")
    if e["task"]["status"]!="done":
        bridge(s,"task",room=s["room"],me=s["worker"],id=s["task"],status="done",result=s["result"])
    if voice_enabled and not s.get("voice_lead_replied"):
        if s.get("voice_phase") not in ("returning","expired"):
            s.update(voice_phase="expired",voice_end_reason="The implementation session ended before a return request.")
            save(path,s)
        progress(s,"handback","The original lead is collecting the worker consultation before review.")
        client(path, "handback", "Resume as the same lead who delegated this task. Use read_voice_handoff to read "
               "the worker result, human questions, answers and return request. Answer the human's last request "
               "and explain what will be reviewed next. Use acknowledge_voice_return to post this reply before "
               "the independent review. Do not publish or claim review has finished.", project)
        s = load(path)
        require(s.get("voice_lead_replied"), "The original lead did not post its handback. Resume to retry.")
    if not s.get("verdict"):
        request=rpc("workspace_review",room=s["room"],id=s["task"],project=str(project),reviewer=s["reviewer"],
                    expected_head=s["head"],expected_base=s["base"],request_id="factory-"+s["run"])
        matches=[r for r in request["reviews"] if r["head"]==s["head"] and r["reviewer"]==s["reviewer"]]
        require(len(matches)==1,"Cannot identify the commit-pinned review.")
        review=matches[0];s["review"]=review["id"];save(path,s)
        if review["state"]=="requested":
            progress(s,"reviewing",f"{s['reviewer']} is reviewing commit {s['head'][:12]}.")
            client(path,"review",f"You are the independent reviewer {s['reviewer']}. Read your request via crossthreads_room_wait. Inspect the exact committed diff via inspect_commit (empty path = summary, path = file diff, offset = pagination). Check it against this brief: {brief}\nUse submit_review to record an honest approval or request changes. Describe checked evidence, blockers and test limitations. Do not accept a worker's assertion as proof.",s["tree"])
            review=next(r for r in evidence(s)["reviews"] if r["id"]==s["review"])
        require(review["state"] in {"approved","changes_requested"},"The reviewer did not record a commit-pinned decision.")
        s.update(verdict=review["state"],review_text=review.get("response") or "");save(path,s)
    if not s.get("acknowledged"):
        progress(s,"collecting",f"{s['lead']} is collecting the task result and {s['reviewer']}’s decision.")
        client(path,"collect","Use crossthreads_handoff_result to collect your actual worker result and independent review. Then call acknowledge with the task outcome, commit and actual review decision, including any blocker. Do not publish yet.",project)
        s=load(path)
    require(s.get("acknowledged"),"The lead did not acknowledge the returned result.")
    require(s["verdict"]=="approved","The independent reviewer requested changes. Read the decision in the project room.")
    if opts.publish_draft and not s.get("url"):
        body=path.parent/"pull-request.md";body.write_text(f"## Project request\n\n{brief}\n\n## Implementation\n\n{s['result']}\n\n## Independent review\n\n{s['review_text']}\n")
        s["publisher"]=[sys.executable,"-I",str(HERE/"publish-reviewed-draft.py"),"--project",str(project),"--room",s["room"],
                        "--task",s["task"],"--head",s["head"],"--reviewer",s["reviewer"],"--review-id",s["review"],
                        "--repo",opts.repo,"--base",opts.base,"--title",s["title"],"--body-file",str(body)]
        save(path,s)
        progress(s,"publishing","Running publication checks for the approved commit and opening the authorized draft.")
        client(path,"publish","The human explicitly requested a draft. Call the currently loaded MCP tool mcp__factory_lead__publish_reviewed_draft with {} now. This is the publication phase of the same approved task. The tool runs mandatory checks and publishes only the approved revision. Report its returned URL.",project)
        s=load(path);require(s.get("url"),s.get("publication_error") or "Draft publication did not complete. Check the project's test and GitHub configuration.")
    s["finished"]=True;save(path,s)
    message = "Completed the independent review of " + s["head"][:12] + "."
    if s.get("url"):
        message += " Draft: " + s["url"]
        if s.get("checks"):
            message += "\nVerified checks: " + ", ".join(s["checks"])
    progress(s, "completed", message, head=s["head"], url=s.get("url"), checks=s.get("checks", []))


def main():
    os.umask(0o077)
    parser=argparse.ArgumentParser(description=__doc__)
    for arg in ("project","request","run-id"):
        parser.add_argument("--"+arg,required=True)
    for arg,default in (("lead","Claude"),("worker","Codex"),("reviewer","Béa")):
        parser.add_argument("--"+arg,default=default)
    parser.add_argument("--state-dir")
    parser.add_argument("--repo")
    parser.add_argument("--base")
    parser.add_argument("--expected-head")
    parser.add_argument("--publish-draft",action="store_true")
    parser.add_argument("--voice-handoff",action="store_true",help="Keep the implementing Codex session available for a bounded human consultation before review.")
    args=parser.parse_args()
    folder=Path(args.state_dir or tempfile.mkdtemp(prefix="crossthreads-factory-"))
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    if os.name=="posix":
        import fcntl
        require(folder.stat().st_uid==os.getuid() and not folder.stat().st_mode & 0o077,"Use a private, owner-only run directory.")
    path=folder/"state.json"
    try:
        with (folder/"run.lock").open("a") as lock:
            if os.name=="posix":
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            run(args,path)
    except (FactoryError, OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        msg=str(exc) if isinstance(exc,FactoryError) else "The local run could not continue ("+type(exc).__name__+"). Verify local tools, credentials and the project checkout."
        progress(load(path) if path.exists() else {},"blocked",msg)
        return 1
    return 0


if __name__=="__main__":
    sys.exit(main())
