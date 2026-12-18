#!/usr/bin/env python3
"""Exercise Claude Code -> Codex -> Claude Code with the real local MCP bridge.

Run cargo build --locked -p ct-mcp --bin ct-mcp first, then
cargo build --locked -p ct-daemon --example room-canary. Both CLIs must
be signed in. This spends provider usage on a synthetic project and question.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BIN = ROOT / "target/debug"


def mcp(name, args, env, cwd):
    call = dict(jsonrpc="2.0", id=1, method="tools/call",
                params={"name": "crossthreads_" + name, "arguments": args})
    p = subprocess.run([str(BIN / "ct-mcp")], input=json.dumps(call) + "\n",
                       capture_output=True, text=True, env=env, cwd=cwd, check=True, timeout=25)
    result = json.loads(p.stdout)["result"]
    if result.get("isError"):
        raise RuntimeError(result["content"][0]["text"])
    return result["content"][0]["text"]


def agent(command, cwd, label):
    print(f"Running {label}…", flush=True)
    try:
        p = subprocess.run(command, cwd=cwd, stdin=subprocess.DEVNULL,
                           capture_output=True, text=True, timeout=240)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"{label} timed out") from None
    if p.returncode:
        # Never echo raw client traces (they may contain account metadata).
        reasons = ["not logged in", "unauthorized", "quota", "rate limit",
                   "usage limit", "authentication", "permission denied", "not trusted",
                   "stream disconnected", "not supported", "invalid"]
        diagnostics = (p.stderr + p.stdout).lower()
        matched = [r for r in reasons if r in diagnostics]
        raise RuntimeError(f"{label} exited {p.returncode}: " + (", ".join(matched) or "client error"))
    if label == "Codex specialist" and "crew-" not in p.stdout:
        hints = [word for word in ("approval", "timeout", "unavailable", "credentials", "not connected")
                 if word in p.stdout.lower()]
        raise RuntimeError("Codex did not return the project marker" + (": " + ", ".join(hints) if hints else ""))
    return p.stdout


def canary(project, env, receipt):
    run_id = secrets.token_hex(4)
    room = "live-canary-" + run_id
    lead_name = "claude-" + run_id
    worker_name = "codex-" + run_id
    print(f"Testing room {room} with {lead_name} and {worker_name}", flush=True)
    cfg = project.parent / "bridge.json"
    wire = {k: env[k] for k in ("CROSSTHREADS_ADDR", "CROSSTHREADS_LOCAL_KEY_FILE") if k in env}
    cfg.write_text(json.dumps({"mcpServers": {"ct": {"command": str(BIN / "ct-mcp"), "env": wire}}}))
    names = ["crossthreads_handoff", "crossthreads_handoff_result", "crossthreads_room_send"]
    inventory = subprocess.run([str(BIN / "ct-mcp")], env=env, cwd=project, check=True,
                               input='{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',
                               capture_output=True, text=True, timeout=10)
    hidden = ["mcp__ct__" + tool["name"] for tool in json.loads(inventory.stdout)["result"]["tools"]
              if tool["name"] not in names]
    claude = ["claude", "-p", "--verbose", "--output-format", "stream-json", "--permission-mode", "dontAsk", "--no-session-persistence",
              "--disable-slash-commands", "--setting-sources", "project", "--strict-mcp-config",
              "--settings", '{"disableAllHooks":true}', "--system-prompt",
              "Complete this synthetic room acceptance check using only the requested MCP tools.",
              "--disallowedTools", ",".join(hidden), "--tools", "Read", "--mcp-config", str(cfg), "--allowedTools",
              ",".join(["Read(./README.md)"] + ["mcp__ct__" + n for n in names])]
    a, b = 10 + secrets.randbelow(80), 10 + secrets.randbelow(80)
    token = "crew-" + secrets.token_hex(3)
    readme = project / "README.md"
    readme.write_text(f"# Crew acceptance project\n\nProject marker: {token}\n")
    lead_prompt = ("Read the project README.md with Read to find its marker. "
                   f'Call crossthreads_handoff exactly once with room "{room}", me "{lead_name}", to "{worker_name}", '
                   f'question "What is {a} plus {b}?", context containing the exact marker from README.md. '
                   "Ask the specialist to return the sum and marker. "
                   "Immediately call crossthreads_handoff_result with the same room, alias and actual ID, "
                   "timeout 40. If pending, wait again. Once completed, send the human a single line "
                   "starting DONE with the actual task ID, numerical answer, and project marker. "
                   f'Use crossthreads_room_send with me "{lead_name}", to "human", wait false. '
                   "Then return the actual task ID, answer and marker.")

    codex = ["codex", "exec", "--ignore-user-config", "--ignore-rules", "--ephemeral",
             "--skip-git-repo-check", "-s", "read-only", "-C", str(project)]
    settings = {f'projects."{project}".trust_level': "trusted",
                "mcp_servers.ct.command": str(BIN / "ct-mcp"),
                "mcp_servers.ct.enabled_tools": ["crossthreads_room_wait", "crossthreads_task"],
                "approval_policy": "never", "features.shell_tool": False,
                "model_reasoning_effort": "low"}
    for tool in settings["mcp_servers.ct.enabled_tools"]:
        settings[f"mcp_servers.ct.tools.{tool}.approval_mode"] = "approve"
    for key, value in wire.items():
        settings["mcp_servers.ct.env." + key] = value
    for key, value in settings.items():
        codex += ["-c", key + "=" + json.dumps(value)]
    specialist = (f'Call crossthreads_room_wait with room "{room}", me "{worker_name}", timeout 40. '
                  "If empty, wait again. Read the task ID, question, and marker from the inbox. Compute the answer. "
                  f'Call crossthreads_task with the same room and ID, me "{worker_name}", status done, '
                  "and a result containing the numerical answer and the marker exactly as given. "
                  "Use only those two MCP tools. Return the result.")
    with ThreadPoolExecutor(max_workers=2) as pool:
        lead = pool.submit(agent, claude + ["--", lead_prompt], project, "Claude lead")
        worker = pool.submit(agent, codex + [specialist], project, "Codex specialist")
        worker_reply, lead_stream = worker.result(), lead.result()
    tools = []
    for event in map(json.loads, lead_stream.splitlines()):
        if event.get("type") == "assistant":
            tools.extend(block for block in event["message"]["content"] if block["type"] == "tool_use")
    if not any(t["name"] == "Read" and (project / t["input"].get("file_path", "")).resolve() == readme for t in tools):
        raise RuntimeError("The lead did not read the shared project README")
    board = mcp("tasks", {"room": room}, env, project)
    task = re.search(r"tk_[a-zA-Z0-9_-]+", board)
    if not task:
        raise RuntimeError("Claude did not record a handoff")
    ident = task[0]
    if not any(t["name"].endswith("crossthreads_handoff_result") and t["input"].get("id") == ident for t in tools):
        raise RuntimeError("The original Claude session did not retrieve the assigned task")
    print(f"Claude handed off {ident}: {a} + {b} ({token})", flush=True)
    expected = str(a + b)
    result = mcp("handoff_result", {"me": lead_name, "room": room, "id": ident, "timeout": 0}, env, project)
    if any(token not in s or not re.search(r"\b" + expected + r"\b", s) for s in (result, worker_reply)):
        detail = [phrase for phrase in ("unavailable", "not available", "not connected", "not enabled",
                  "not listed", "not configured", "permission", "approval", "not found", "no unread")
                  if phrase in worker_reply.lower()]
        raise RuntimeError(f"Codex completion missing: board={result!r}, client hints={detail}")
    print(f"Codex completed {ident} with {expected} and {token}", flush=True)
    history = mcp("room_history", {"room": room}, env, project)
    if not any(f"{lead_name}→human" in line and "DONE" in line and ident in line and token in line and expected in line
               for line in history.splitlines()):
        raise RuntimeError("The lead acknowledgment was missing from the room history")
    if receipt:
        lines = [
            "# Live agent handoff receipt", "",
            f"Verified {datetime.now(timezone.utc).isoformat(timespec='seconds')}.", "",
            "One Claude Code session read the project marker from README.md, delegated, collected the result by task ID, and addressed its final answer to the human. Codex received the question through the production MCP bridge.",
            "", f"- Room `{room}`", f"- Task `{ident}`", f"- Lead question: What is {a} plus {b}?",
            f"- Specialist answer: {expected}", f"- Marker from the project README: `{token}`", f"- Lead alias: `{lead_name}`", f"- Specialist alias: `{worker_name}`", "",
            "## Recorded room history", "", "```text", history, "```", "",
            "## Result collected by the lead", "", "```text", result, "```", "",
        ]
        # Exclusive creation keeps an earlier verified receipt intact.
        with receipt.open("x") as out:
            out.write("\n".join(lines))
    print(f"Confirmed Claude acknowledgment in room history for {ident}: {expected}, {token}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt", type=Path, help="Write verified room history and result to a new Markdown file.")
    parser.add_argument("--existing-daemon", metavar="127.0.0.1:PORT",
                        help="Save the test in a new room on this local daemon, using its normal local key file.")
    args = parser.parse_args()
    if args.existing_daemon and not re.fullmatch(r"127\.0\.0\.1:[0-9]{1,5}", args.existing_daemon):
        parser.error("Use a local IPv4 loopback endpoint.")
    if args.receipt and args.receipt.exists():
        parser.error("Choose a new receipt filename.")
    with tempfile.TemporaryDirectory(prefix="ct-live-") as temp:
        project = Path(temp).resolve() / "project"
        project.mkdir()
        if args.existing_daemon:
            import socket
            host, port = args.existing_daemon.split(":")
            with socket.create_connection((host, int(port)), timeout=3):
                pass
            canary(project, {**os.environ, "CROSSTHREADS_ADDR": args.existing_daemon}, args.receipt)
            raise SystemExit(0)
        key = secrets.token_hex(32)
        key_file = project.parent / "local.key"
        key_file.write_text(key)
        key_file.chmod(0o600)
        env = {**os.environ, "CROSSTHREADS_LOCAL_KEY_FILE": str(key_file)}
        env.pop("CROSSTHREADS_LOCAL_KEY", None)
        server = subprocess.Popen([str(BIN / "examples/room-canary")], cwd=project, stdout=subprocess.PIPE,
                                  text=True, env={**env, "CROSSTHREADS_LOCAL_KEY": key})
        try:
            env["CROSSTHREADS_ADDR"] = server.stdout.readline().strip()
            if not env["CROSSTHREADS_ADDR"].startswith("127.0.0.1:"):
                raise RuntimeError("Isolated daemon failed to start")
            canary(project, env, args.receipt)
        finally:
            server.terminate()
            server.wait(timeout=10)
