"""Factory project identity and task-worktree checks before launching any agent."""
from argparse import Namespace
from pathlib import Path
import os
import runpy
import tempfile
import unittest
from unittest.mock import patch

RUNNER = runpy.run_path(str(Path(__file__).resolve().parents[1] / "factory-run.py"))
FactoryError = RUNNER["FactoryError"]


class FactoryCheckoutTest(unittest.TestCase):
    def test_different_repository_stops_before_agent_launch(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            brief = root / "brief"
            brief.write_text("Test the change.")
            opts = Namespace(project=root, request=brief, run_id="abcd0123", expected_head="abc",
                             publish_draft=True, repo="org/expected", base="main", lead="A", worker="B", reviewer="C")
            run = RUNNER["run"]
            def git(_, *args):
                return str(root) if "--show-toplevel" in args else "abc"
            with patch.dict(run.__globals__, {"git":git, "rpc":lambda *_a, **_kw: {"room":"github.com/org/other"},
                                             "client":self.fail}), patch("shutil.which", return_value=str(brief)), \
                    patch.dict(os.environ, {"CROSSTHREADS_MCP_BIN":str(brief),"CROSSTHREADS_LOCAL_KEY_FILE":str(brief)}):
                with self.assertRaisesRegex(FactoryError, "repository"):
                    run(opts, root / "state")
            self.assertFalse((root / "state").exists())

    def test_resumed_run_checks_actual_branch_worktree_and_pinned_commit(self):
        verify = RUNNER["verify_task_checkout"]
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            worker = root / "worker"
            worker.mkdir()
            state = dict(room="repo", task="tk_1", tree=str(worker), start="base", head="reviewed")
            actual = dict(room="repo", task={"id":"tk_1"}, worktree=str(worker), branch="ct/tk_1", base="base", head="reviewed")
            verify(state, actual)
            for change in ({"room":"other"}, {"task":{"id":"tk_other"}}, {"worktree":str(root)},
                           {"branch":"main"}, {"head":"different"}, {"base":"other"}):
                with self.subTest(change=change), self.assertRaises(FactoryError):
                    verify(state, {**actual, **change})


if __name__ == "__main__":
    unittest.main()
