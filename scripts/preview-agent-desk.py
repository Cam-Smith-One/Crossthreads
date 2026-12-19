#!/usr/bin/env python3
"""Serve the built Agent desk UI with a small, in-memory sample crew."""
import argparse
import json
import time
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit
from threading import Lock

DIST = Path(__file__).resolve().parents[1] / "ui" / "dist"
ROOM = "design/agent experience"
CREW = ("Claude", "Codex", "Grok")
SAMPLE = "Sample workspace · scripted agents"


def sample_qr(url):
    """A QR code for the sample pairing link, when the optional qrcode package is installed."""
    try:
        import qrcode
        import qrcode.image.svg
    except ImportError:
        return None
    return qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage).to_string(encoding="unicode")


class SampleCrew:
    def __init__(self):
        self.started = int(time.time())
        self.messages = []
        self.next_id = 1
        # Grok starts away, so the preview shows how to start an agent again.
        self.listening = {"Claude", "Codex"}
        self.threads = [
            dict(id=str(i), title=title, tools=[tool], branches=["main"],
                 session_count=2, status="active", repo_label="Sample workspace",
                 last_activity=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                 standing={"summary": summary})
            for i, (title, tool, summary) in enumerate([
                ("First-run voice handoff", "claude-code", "Claude is coordinating the first conversation and the return to your lead."),
                ("Room continuity", "codex", "Codex is checking that specialists keep the original brief in view."),
            ])
        ]

    def post(self, author, recipient, text):
        ident = self.next_id
        self.next_id += 1
        self.messages.append(dict(id=ident, room=ROOM, ts=int(time.time()), text=text,
                                  to=recipient, author=author, human=author == "you"))
        self.messages = self.messages[-100:]
        return ident

    def room(self):
        task = dict(id="first-run", room=ROOM, title="Choose the launch experience",
                    brief="Review the onboarding flow", result="Which first-run flow should we ship?",
                    created_by="Claude", owner="Codex", status="blocked", files=[],
                    created=self.started * 1000, updated=self.started * 1000, device="Studio")
        agents = [dict(name=name, seen=int(time.time()) - (0 if name in self.listening else 1800), listening=name in self.listening) for name in CREW]
        return dict(room=ROOM, label="Sample workspace · Agent experience", agents=agents,
                    messages=len(self.messages), turns=1, max_turns=0, last_ts=self.started,
                    closed=False, claims=[], tasks=[task], asks_here=[])

    def thread(self, ident):
        base = next((t for t in self.threads if t["id"] == ident), None)
        if base is None:
            return None
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        tool = base["tools"][0]
        sessions = [dict(conversation_id=f"{ident}-{n}", session_key=f"{ident}-{n}", tool=tool, project="~/code/sample",
                         title=title, started_at=now, last_activity=now, branch="main", message_count=count)
                    for n, (title, count) in enumerate([("Draft the first-run flow", 42), ("Wire the voice return to the lead", 18)])]
        notes = [dict(id=f"{ident}-note", thread_id=ident, kind="decision", text="Start with text; offer voice when you want to talk.",
                      author="Claude", device="Studio", created=self.started * 1000, removed=False, updated=self.started * 1000)]
        return dict(base, message_count=60, first_activity=now, pending_suggestions=0,
                    standing=dict(base["standing"], next="Review the onboarding copy with Codex."),
                    sessions=sessions, links=[], suggestions=[], notes=notes, parts=[])

    def glance(self):
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        resets = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 3 * 3600))
        return dict(generated_at=now, today_sessions=4, today_projects=1, week_sessions=19,
                    providers=[dict(tool="claude-code", today_sessions=3, week_sessions=12, avg_daily_sessions=2.4,
                                    quota=dict(used=62, limit=100, resets_at=resets, source="sample")),
                               dict(tool="codex", today_sessions=1, week_sessions=7, avg_daily_sessions=1.1, quota=None)],
                    fluency_overall=0, fluency_weakest=None, unresolved=0, focus=None)

    def rpc(self, request):
        op = request.get("op")
        if op == "room_post":
            text = request.get("text")
            if request.get("room") != ROOM or not isinstance(text, str) or not text.strip():
                raise ValueError("Choose the sample room and enter a message.")
            lead = request.get("to") or "Claude"
            if lead not in CREW:
                raise ValueError("Choose a sample agent.")
            partner = "Codex" if lead != "Codex" else "Grok"
            ident = self.post("you", request.get("to"), text)
            self.post(lead, partner, "Sample handoff: review the brief and flag the decision that needs a human.")
            self.post(partner, lead, "Sample result: the open question is whether to start with voice or text.")
            self.post(lead, "you", "Sample synthesis: the crew suggests starting with text and offering voice when you want to talk. Which do you prefer?")
            return {"id": ident}
        if op == "room_message_page":
            before = request.get("before") or 1 << 62
            limit = int(request.get("limit") or 100)
            page = [m for m in self.messages if m["id"] < before and m["room"] == request.get("room")]
            return {"messages": page[-limit:]}
        if op == "crew_project_folder":
            return {"folder": "/sample/agent-experience"}
        if op == "thread":
            return {"thread": self.thread(request.get("id"))}
        if op == "room_messages":
            after = int(request.get("after", 0))
            return {"messages": [m for m in self.messages if m["id"] > after and m["room"] == request.get("room")]}
        responses = {
            "rooms": {"rooms": [self.room()]}, "threads": {"threads": self.threads},
            "session": {"phone": False, "can_post": True},
            "status": {"conversations": 4, "embeddings": 0, "embedder": "sample", "tools": [["codex", 2, 0], ["claude-code", 2, 0]]},
            "devices": {"devices": [{"name": "Studio", "online": True, "local": True}]},
            "setup_status": {"setup": dict(hooks_claude=True, hooks_codex=True, mcp_claude=True, mcp_codex=True,
                                          skill_claude=True, skill_codex=True, model=True, devices=1, devices_can_message=1)},
            "weekly_review": {"markdown": "", "generated_at": ""},
            "glance": {"glance": self.glance()},
            "phone_status": {"enabled": True, "listening": True, "url": "http://studio.local:7777", "error": None, "phones": []},
            "phone_pair": {"code": "482913", "url": "http://studio.local:7777/pair#482-913", "qr_svg": sample_qr("http://studio.local:7777/pair#482-913"), "expires_secs": 300},
        }
        return responses.get(op, {"type": "error", "message": "This sample supports the agent desk and room conversation. Open Crossthreads to use this feature."})


class Preview(SimpleHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path in ("/", "/index.html"):
            html = (DIST / "index.html").read_text()
            label = f'<div style="position:fixed;right:8px;top:4px;z-index:40;font:10px system-ui;background:#172729;color:#b4e3d8;padding:3px 7px;border-radius:5px;pointer-events:none">{SAMPLE}</div>'
            self.reply("text/html;charset=utf-8", html.replace("</body>", label + "</body>").encode())
        else:
            super().do_GET()

    def do_POST(self):
        origin = f"http://127.0.0.1:{self.server.server_port}"
        if (self.path != "/api/rpc" or self.headers.get("Host") != urlsplit(origin).netloc
                or self.headers.get("Origin", origin) != origin
                or self.headers.get_content_type() != "application/json"):
            return self.send_error(403)
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 32768:
                return self.send_error(413)
            request = json.loads(self.rfile.read(size))
            if not isinstance(request, dict):
                return self.send_error(400)
            with self.server.lock:
                data = self.server.crew.rpc(request)
        except (ValueError, TypeError):
            return self.send_error(400)
        self.reply("application/json", json.dumps(data).encode())

    def reply(self, mime, data):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=48733)
    args = parser.parse_args()
    if not (DIST / "index.html").exists():
        parser.exit(1, "Build the UI first with cd ui && npm ci && npm run build.\n")
    with ThreadingHTTPServer(("127.0.0.1", args.port), partial(Preview, directory=str(DIST))) as server:
        server.crew = SampleCrew()
        server.lock = Lock()
        print(f"{SAMPLE} at http://127.0.0.1:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
