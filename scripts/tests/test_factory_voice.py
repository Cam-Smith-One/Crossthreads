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

    def test_required_greeting_is_written_by_lead_before_delegation(self):
        state = dict(self.state,voice_greeting_required=True)
        del state["task"]
        TOOLS["save"](self.path,state)
        seen = []
        def handoff(s,tool,**args):
            self.assertEqual(tool,"handoff")
            seen.append(json.loads(self.path.read_text())["voice_greeting"])
            return "Assigned tk_12ab"
        hand = {"question":"Check the readme", "context":"Update the install example."}
        voice_plan = TOOLS["inventory"]("plan",True)[0]["inputSchema"]
        self.assertIn("greeting",voice_plan["required"])
        self.assertNotIn("greeting",TOOLS["inventory"]("plan")[0]["inputSchema"]["properties"])
        with patch.dict(call.__globals__,{"bridge":handoff}):
            with self.assertRaises(Error): call(self.path,"plan","crossthreads_handoff",hand)
            greeting = "I’ll have Codex check the install example."
            call(self.path,"plan","crossthreads_handoff",{**hand,"greeting":greeting})
        self.assertEqual(seen,[greeting])
        self.assertEqual(json.loads(self.path.read_text())["task"],"tk_12ab")

    def test_greeting_delivery_recovers_uncertain_post_and_ignores_other_authors(self):
        state = dict(self.state,voice_greeting_required=True,voice_greeting="I’ll check the invoice.")
        TOOLS["save"](self.path,state)
        post = dict(room=state["room"],author=state["lead"],to="human",text="[tk_a] I’ll check the invoice.")
        history = [dict(post,author="other-lead")]
        sent = []
        def lost_receipt(s,tool,**args):
            self.assertEqual(tool,"room_send")
            self.assertEqual((args["room"],args["me"],args["to"],args["text"]),
                             (post["room"],post["author"],post["to"],post["text"]))
            sent.append(args)
            history.append(post)
            raise OSError("connection lost after delivery")
        deliver = RUN["deliver_lead_greeting"]
        with patch.dict(deliver.__globals__, {"rpc":lambda *a,**kw: {"messages":history},"bridge":lost_receipt}):
            with self.assertRaises(OSError): deliver(self.path,state)
            self.assertFalse(json.loads(self.path.read_text()).get("voice_lead_greeted"))
            deliver(self.path,state)
            deliver(self.path,state)
        self.assertEqual(len(sent),1)
        self.assertTrue(json.loads(self.path.read_text())["voice_lead_greeted"])

    def test_recorded_session_ids_come_from_native_client_output(self):
        record = RUN["record_voice_session"]
        record(self.path,io.BytesIO(b'{"type":"thread.started","thread_id":"original-codex"}\n'),"worker")
        record(self.path,io.BytesIO(b'{"type":"system","subtype":"init","session_id":"original-claude"}\n'),"handback")
        saved = json.loads(self.path.read_text())
        self.assertEqual(saved["voice_worker_session"],"original-codex")
        self.assertEqual(saved["voice_lead_session"],saved["session"])
        with self.assertRaises(Error):
            record(self.path,io.BytesIO(b'{"type":"system","subtype":"init","session_id":"other"}\n'),"handback")
