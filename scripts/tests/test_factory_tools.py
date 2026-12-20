"""Local checks for run-scoped tools; requires Git, no daemons or provider accounts."""
import json
from pathlib import Path
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1]
MODULE = runpy.run_path(str(SCRIPTS / "factory-tools.py"))
call = MODULE["call_tool"]
FactoryError = MODULE["FactoryError"]


class FactoryToolsTest(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.state = self.root / "state.json"
        self.s = {"room":"local", "task":"tk_acbd", "head":"a" * 40, "review":"rv_123",
                  "publish":False, "acknowledged":True, "verdict":"approved"}
        self.save()

    def save(self):
        self.state.write_text(json.dumps(self.s))

    def test_only_lead_can_publish_and_needs_explicit_approval(self):
        for phase in ("plan","review","worker","collect","publish"):
            with self.assertRaises(FactoryError):
                call(self.state,phase,"publish_reviewed_draft",{})
        for field, value in (("verdict","changes_requested"), ("acknowledged",False)):
            with self.subTest(field=field):
                original = self.s.copy()
                self.s.update(publish=True)
                self.s[field] = value
                self.save()
                with self.assertRaises(FactoryError):
                    call(self.state,"publish","publish_reviewed_draft",{})
                self.s = original

    def test_resumed_lead_inventory_is_stable_but_early_publication_is_denied(self):
        tool = "publish_reviewed_draft"
        lead = MODULE["inventory"]("plan")
        self.assertIn(tool, [entry["name"] for entry in lead])
        self.assertEqual(lead, MODULE["inventory"]("collect"))
        self.assertEqual(lead, MODULE["inventory"]("publish"))
        self.s.update(publish=True, publisher=["unused"])
        self.save()
        for phase in ("plan", "collect", "review", "worker"):
            with self.subTest(phase=phase), patch.object(subprocess, "run") as helper:
                with self.assertRaisesRegex(FactoryError, "unavailable in this phase"):
                    call(self.state, phase, tool, {})
                helper.assert_not_called()

    def test_receipt_must_match_review_and_commit(self):
        self.s.update(publish=True, publisher=["unused"])
        self.save()
        receipt={"url":"https://github.com/example/project/pull/10", "head":self.s["head"],
                 "review_id":self.s["review"], "status":"draft"}
        for changed in ({"head":"b"*40}, {"review_id":"rv_other"}, {"status":"ready"}, {}):
            result = subprocess.CompletedProcess([],0,stdout=json.dumps({**receipt,**changed}))
            with patch.object(subprocess,"run",return_value=result):
                if changed:
                    with self.assertRaises(FactoryError):
                        call(self.state,"publish","publish_reviewed_draft",{})
                else:
                    self.assertEqual(call(self.state,"publish","publish_reviewed_draft",{}),receipt["url"])

    def test_commit_stays_on_pinned_local_task_branch(self):
        work = self.root / "work"
        work.mkdir()
        def git(*args):
            return subprocess.check_output(["git","-C",str(work),*args],text=True,stderr=subprocess.DEVNULL).strip()
        git("init","-b","main")
        git("config","user.name","Factory Test")
        git("config","user.email","factory@localhost")
        readme = work / "README.md"
        readme.write_text("Before\n")
        git("add","README.md")
        git("commit","-m","Initial")
        self.s.update(tree=str(work),base=git("rev-parse","HEAD"),title="Update README")
        readme.write_text("After\n")
        with self.assertRaises(FactoryError):
            MODULE["stage_and_commit"](self.s)
        git("switch","-c","ct/"+self.s["task"])
        head=MODULE["stage_and_commit"](self.s)
        self.s["head"]=head
        self.assertEqual(git("rev-parse","HEAD^"),self.s["base"])
        self.assertIn("+After",MODULE["inspect_commit"](self.s,"README.md",0))
        with self.assertRaises(FactoryError):
            MODULE["inspect_commit"](self.s,"../other",0)
        with self.assertRaises(FactoryError):
            MODULE["stage_and_commit"](self.s)


if __name__=="__main__":
    unittest.main()
