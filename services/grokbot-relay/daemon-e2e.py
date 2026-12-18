"""Exercise the production daemon and relay against a loopback HTTPS stand-in."""
import contextlib
import http.server
import json
import os
import re
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request

HERE = Path(__file__).resolve().parent
ANSWER = "The local routine received the brief and returned this receipt."


def available_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def until_ready(check, process):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Service exited before it was ready.")
        try:
            return check()
        except (OSError, EOFError):
            time.sleep(0.1)
    raise RuntimeError("Service readiness timed out.")


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def run(root, cleanup):
    local_key, desktop_key, webhook_key = [secrets.token_urlsafe(36) for _ in range(3)]
    relay_port, daemon_port = available_port(), available_port()
    while relay_port == daemon_port:
        daemon_port = available_port()
    origin = f"http://127.0.0.1:{relay_port}"
    received, deliveries = threading.Event(), []
    room, bot = "routine-canary", "fixture-reviewer"

    class Routine(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_POST(self):
            if self.path != "/routine" or self.headers.get("Authorization") != "Bearer " + webhook_key:
                self.send_error(403)
                return
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            deliveries.append(payload)
            self.send_response(200)
            self.end_headers()
            received.set()

    cert, private_key = root / "cert.pem", root / "key.pem"
    conf = root / "cert.conf"
    conf.write_text("[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n"
                    "[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=CA:TRUE\n")
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                    "-keyout", str(private_key), "-out", str(cert), "-days", "1",
                    "-config", str(conf)], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    routine = cleanup.enter_context(http.server.ThreadingHTTPServer(("127.0.0.1", 0), Routine))
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, private_key)
    routine.socket = tls.wrap_socket(routine.socket, server_side=True)
    threading.Thread(target=routine.serve_forever, daemon=True).start()
    cleanup.callback(routine.shutdown)

    # Whitelist process environment so the harness cannot reuse operator configuration.
    base = dict(PATH=os.environ["PATH"], HOME=str(root), TMPDIR=str(root))
    def launch(command, env):
        process = subprocess.Popen(command, cwd=root, env={**base, **env}, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL)
        cleanup.callback(stop, process)
        return process

    def start_relay():
        routine_url = f"https://127.0.0.1:{routine.server_port}/routine"
        proc = launch(["node", str(HERE / "server.mjs")], {
            "RELAY_PUBLIC_ORIGIN": origin, "RELAY_BOTS_JSON": json.dumps({bot: {"url": routine_url, "key": webhook_key}}),
            "RELAY_DESKTOP_KEY": desktop_key, "RELAY_DB": str(root / "relay.sqlite"),
            "NODE_EXTRA_CA_CERTS": str(cert), "PORT": str(relay_port), "HOST": "127.0.0.1"})
        def listening():
            with socket.create_connection(("127.0.0.1", relay_port), timeout=1):
                pass
        until_ready(listening, proc)
        return proc

    def rpc(op, **kwargs):
        with socket.create_connection(("127.0.0.1", daemon_port), timeout=15) as conn:
            with conn.makefile("rwb") as stream:
                def send(payload):
                    stream.write(json.dumps(payload).encode() + b"\n")
                    stream.flush()
                    return json.loads(stream.readline())
                assert send({"op": "hello", "key": local_key})["ok"]
                response = send({"op": op, **kwargs})
                if response["type"] == "error":
                    raise RuntimeError(op + ": " + response["message"])
                return response

    def start_daemon():
        proc = launch([str(HERE.parents[1] / "target/debug/crossthreadsd"), "--no-watch", "--no-auto-index"], {
            "CROSSTHREADS_ADDR": f"127.0.0.1:{daemon_port}", "CROSSTHREADS_DB": str(root / "desk.sqlite"),
            "CROSSTHREADS_LOCAL_KEY": local_key, "CROSSTHREADS_LOCAL_KEY_FILE": str(root / "local.key"),
            "CROSSTHREADS_FED_CONFIG": str(root / "federation.json"), "CROSSTHREADS_PHONE_CONFIG": str(root / "phone.json"),
            "CROSSTHREADS_GROK_BOT_URL": origin, "CROSSTHREADS_GROK_BOT_TOKEN": desktop_key, "CROSSTHREADS_GROK_BOT_NAME": bot})
        assert until_ready(lambda: rpc("grok_bot_status"), proc)["ready"]
        return proc

    relay, daemon = start_relay(), start_daemon()
    task = rpc("workspace_task", room=room, title="Receipt test", brief="Return the loopback receipt.")["task"]
    args = dict(room=room, id=task["id"])
    assert rpc("grok_bot_assign", **args)["status"] == "pending"
    assert received.wait(3), "Routine did not receive the authenticated HTTPS request"
    payload = deliveries[0]
    assert payload["task"]["brief"] == task["brief"]
    assert rpc("grok_bot_assign", **args)["status"] == "pending"
    stop(relay)
    offline = rpc("grok_bot_poll", **args)
    assert offline["status"] == "pending" and "unavailable" in offline["message"].lower()
    stop(daemon)
    start_relay()
    start_daemon()
    assert rpc("grok_bot_poll", **args)["status"] == "pending"

    def callback_twice(payload):
        # Replay the callback as if the routine lost the original acknowledgement.
        callback = payload["callback"]
        assert callback["url"] == origin + "/v1/results/" + payload["task"]["id"]
        request = urllib.request.Request(callback["url"], data=json.dumps({"answer": ANSWER}).encode(),
                                         headers={"Authorization": "Bearer " + callback["bearer"], "Content-Type": "application/json"})
        for _ in range(2):
            with urllib.request.urlopen(request, timeout=4) as response:
                assert response.status == 200

    callback_twice(payload)
    for _ in range(2):
        assert rpc("grok_bot_poll", **args)["status"] == "done"
    rpc("grok_bot_sync")
    tasks = [t for r in rpc("rooms")["rooms"] for t in r["tasks"] if t["id"] == task["id"]]
    assert len(tasks) == 1 and tasks[0]["status"] == "done" and tasks[0]["result"] == ANSWER
    messages = rpc("room_messages", room=room)["messages"]
    answers = [m for m in messages if m["author"] == "grok-bot/" + bot and m["to"] == "human" and ANSWER in m["text"]]
    assert len(deliveries) == 1 and len(answers) == 1
    print(f"PASS {task['id']}: one HTTPS delivery, offline poll recovered, relay and daemon restarted, two callback POSTs, "
          f"two completion polls, one finished task and one human-directed room answer (message {answers[0]['id']}).")

    lead_room, disabled_room = "lead-canary", "opt-out-canary"
    def handoff(target_room, title):
        response = rpc("room_handoff", me="claude", room=target_room, to="grok-bot/" + bot,
                       question=title, context="Return only the loopback receipt.")
        match = re.search(r"\btk_[A-Za-z0-9]+\b", response["text"])
        assert match, "Expected a durable handoff ID"
        return match.group()

    handoff(disabled_room, "Disabled room request")
    handoff(lead_room, "Pre-opt-in backlog")
    rpc("grok_bot_sync")
    assert len(deliveries) == 1
    rpc("grok_bot_room", room=lead_room, enabled=True)
    rpc("grok_bot_sync")
    assert len(deliveries) == 1, "Enabling a room submitted an older task"
    received.clear()
    lead_id = handoff(lead_room, "New lead request")
    assert received.wait(25), "Background worker did not send the new lead task"
    assert len(deliveries) == 2 and deliveries[-1]["task"]["title"] == "New lead request"
    callback_twice(deliveries[-1])
    deadline = time.monotonic() + 30
    while True:
        result = rpc("room_handoff_result", room=lead_room, me="claude", id=lead_id, timeout=4)["text"]
        if "[done]" in result or time.monotonic() > deadline:
            break
    assert lead_id in result and "[done]" in result and ANSWER in result
    posts = rpc("room_messages", room=lead_room)["messages"]
    notices = [m for m in posts if m["author"] == "grok-bot/" + bot and m["to"] == "claude" and lead_id in m["text"]]
    answers = [m for m in posts if m["author"] == "grok-bot/" + bot and m["to"] == "human" and ANSWER in m["text"]]
    assert len(notices) == len(answers) == 1 and len(deliveries) == 2
    rpc("grok_bot_room", room=lead_room, enabled=False)
    handoff(lead_room, "After opt-out")
    rpc("grok_bot_sync")
    assert len(deliveries) == 2
    print(f"PASS {lead_id}: one background opt-in lead dispatch, one human answer, one coordinator notification, actual handoff result "
          "retrieved by ID; pre-opt-in backlog, disabled room and post-opt-out tasks produced no webhook.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="grok-relay-e2e-") as directory, contextlib.ExitStack() as cleanup:
        run(Path(directory), cleanup)
