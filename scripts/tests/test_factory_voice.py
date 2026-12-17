import io
import json
from pathlib import Path
import runpy
import tempfile
import time
import unittest
from unittest.mock import patch

RUN = runpy.run_path(str(Path(__file__).resolve().parents[1] / "factory-run.py"))
TOOLS = RUN["module"]
call = TOOLS["call_tool"]
Error = TOOLS["FactoryError"]


class FactoryVoiceTest(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.path = Path(self.folder.name)/"state.json"
        self.state = {"voice_enabled":True,"voice_phase":"waiting_worker","run":"12345678",
                      "room":"example/repo","task":"tk_a","worker":"worker-12345678","lead":"lead-12345678",
                      "session":"original-claude","head":"abc","result":"updated README"}
        TOOLS["save"](self.path,self.state)

    def write(self,entries):
        with self.path.with_name("voice-inbox.jsonl").open("w") as file:
            for entry in entries:
                file.write(json.dumps({**{k:self.state[k] for k in ("room","run","task")},**entry})+"\n")

    def test_exact_scope_order_retries_and_original_lead_return(self):
        self.write([{"id":"foreign","action":"ask","room":"other","text":"wrong room"},
                    {"id":"foreign","action":"ask","task":"tk_b","text":"wrong task"},
                    {"id":"foreign","action":"ask","run":"another","text":"wrong run"},
                    {"id":"late","action":"ask","text":"late","submitted_at":int(time.time())+86400},
                    {"id":"question","action":"ask","text":"Which line changed?"},
                    {"id":"return","action":"return","text":"What happens next?"}])
        reply = call(self.path,"worker","wait_voice_turn",{})
        self.assertIn("Which line changed?",reply)
        self.assertNotIn("wrong",reply)
        with self.assertRaises(Error):
            call(self.path,"worker","answer_voice_turn",{"id":"foreign","text":"wrong"})
        posts = []
        def send(state, tool, **args):
            posts.append((args["room"],args["me"],args["to"],args["text"]))
            return "sent"
        with patch.dict(call.__globals__,{"bridge":send}):
            answer = {"id":"question","text":"The install command on line six."}
            call(self.path,"worker","answer_voice_turn",answer)
            call(self.path,"worker","answer_voice_turn",answer)
            self.assertIn("RETURN",call(self.path,"worker","wait_voice_turn",{}))
            with self.assertRaises(Error):
                call(self.path,"worker","acknowledge_voice_return",{"text":"no"})
            recap = json.loads(call(self.path,"handback","read_voice_handoff",{}))
            self.assertEqual(recap["return"],"What happens next?")
            self.assertEqual(recap["conversation"][0]["answer"],answer["text"])
            call(self.path,"handback","acknowledge_voice_return",{"text":"Independent review is next."})
            call(self.path,"handback","acknowledge_voice_return",{"text":"retry"})
        self.assertEqual(posts,[("example/repo","worker-12345678","human","[tk_a] "+answer["text"]),
                                ("example/repo","lead-12345678","human","[tk_a] Independent review is next.")])
        self.assertEqual(json.loads(self.path.read_text())["voice_phase"],"returned")

    def test_expiry_and_opt_in(self):
        self.state.update(voice_phase="worker",voice_until=0,voice_limit=0)
        TOOLS["save"](self.path,self.state)
        self.assertIn("END",call(self.path,"worker","wait_voice_turn",{}))
        self.assertEqual(json.loads(self.path.read_text())["voice_phase"],"expired")
        self.state["voice_enabled"] = False
        TOOLS["save"](self.path,self.state)
        for phase,name in (("worker","wait_voice_turn"),("handback","read_voice_handoff")):
            self.assertNotIn(name,[tool["name"] for tool in TOOLS["inventory"](phase)])
            with self.assertRaises(Error):
                call(self.path,phase,name,{})

    def test_recorded_session_ids_come_from_native_client_output(self):
        record = RUN["record_voice_session"]
        record(self.path,io.BytesIO(b'{"type":"thread.started","thread_id":"original-codex"}\n'),"worker")
        record(self.path,io.BytesIO(b'{"type":"system","subtype":"init","session_id":"original-claude"}\n'),"handback")
        saved = json.loads(self.path.read_text())
        self.assertEqual(saved["voice_worker_session"],"original-codex")
        self.assertEqual(saved["voice_lead_session"],saved["session"])
        with self.assertRaises(Error):
            record(self.path,io.BytesIO(b'{"type":"system","subtype":"init","session_id":"other"}\n'),"handback")
