"""Local release-gate regression tests. GitHub calls are simulated."""
import json
from pathlib import Path
import runpy
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

gate = SimpleNamespace(**runpy.run_path(str(Path(__file__).resolve().parents[1] / "publish-reviewed-draft.py")))


class ReleaseGate(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base_dir = Path(temporary.name).resolve()
        self.project, self.tree = base_dir/"project", base_dir/"task"
        self.project.mkdir()
        git = gate.git
        git(self.project,"init","-q","-b","integration")
        git(self.project,"config","user.email","test@example.invalid")
        git(self.project,"config","user.name","Test")
        git(self.project,"remote","add","origin","https://github.com/example/release.git")
        (self.project/"README.md").write_text("# Project\n")
        git(self.project,"add","README.md")
        git(self.project,"commit","-qm","baseline")
        self.base = git(self.project,"rev-parse","HEAD")
        self.task = "tk_abcdef"
        self.branch = "ct/" + self.task
        git(self.project,"worktree","add","-qb",self.branch,str(self.tree))
        (self.tree/"docs").mkdir()
        (self.tree/"docs/guide.md").write_text("# Guide\n\n[Home](../README.md)\n")
        git(self.tree,"add","docs")
        git(self.tree,"commit","-qm","guide")
        self.head = git(self.tree,"rev-parse","HEAD")
        body = base_dir/"body.txt"
        body.write_text("Release test fixture")
        self.args = SimpleNamespace(project=self.project,room="github.com/example/release",task=self.task,
                                    head=self.head,reviewer="béa",review_id="rv_"+"9"*24, repo="example/release",
                                    base="integration", title="Guide",body_file=body,check_only=False)
        approve = f"APPROVE {self.args.review_id} {self.head} {self.task}\nVerified the documentation."
        self.review = dict(id=self.args.review_id,head=self.head,base=self.base,reviewer="béa",assignee="codex",state="approved",response=approve)
        self.evidence = dict(room=self.args.room, project=str(self.project), worktree=str(self.tree),
                             branch=self.branch, head=self.head,base=self.base,dirty=False,reviews=[self.review],
                             task=dict(id=self.task,room=self.args.room,owner="codex"))
        self.remote = {"refs/heads/integration":self.base}
        self.pr, self.creates = None, 0
        def fake_git(tree,*v):
            if v[:2] == ("ls-remote","--refs"):
                return "\n".join(f"{sha}\t{ref}" for ref,sha in self.remote.items() if ref in v[3:])
            if v[0] == "push":
                self.assertIn("--force-with-lease=refs/heads/"+self.branch+":",v)
                self.assertEqual(v[-2],"https://github.com/example/release.git")
                self.assertEqual(v[-1],self.head+":refs/heads/"+self.branch)
                self.assertNotIn("refs/heads/"+self.branch,self.remote)
                self.remote["refs/heads/"+self.branch] = self.head
                return ""
            return git(tree,*v)
        def fake_gh(tree, path, *flags, data=None):
            self.assertEqual(path,"repos/example/release/pulls")
            if data is None:
                return [self.pr] if self.pr else []
            self.creates += 1
            req = json.loads(data)
            self.assertIs(req["draft"],True)
            self.assertEqual(req["base"],"integration")
            self.assertEqual(req["head"],self.branch)
            repo = dict(full_name="example/release")
            self.pr = dict(number=7,html_url="https://github.com/example/release/pull/7",draft=True,state="open",
                           head=dict(ref=self.branch,repo=repo,sha=self.head),base=dict(ref="integration",repo=repo,sha=self.base))
            raise gate.GateError("Simulated lost response after creation")
        self.addCleanup(patch.stopall)
        patch.dict(gate.publish.__globals__, rpc=lambda _:self.evidence, git=fake_git, gh=fake_gh).start()

    def test_check_only_and_idempotent_draft_after_lost_reply(self):
        self.args.check_only = True
        self.assertEqual(gate.publish(self.args)["status"], "checked")
        self.assertEqual(len(self.remote),1)
        self.args.check_only = False
        for _ in range(2):
            result = gate.publish(self.args)
            self.assertEqual((result["head"],result["number"]), (self.head,7))
        self.assertEqual(self.creates,1)
        self.pr["draft"]=False
        with self.assertRaises(gate.GateError):
            gate.publish(self.args)

    def test_stale_review_dirty_checkout_and_changed_destination_are_blocked(self):
        self.review["state"]="changes_requested"
        with self.assertRaises(gate.GateError): gate.publish(self.args)
        self.review["state"]="approved"
        (self.tree/"untracked").touch()
        with self.assertRaises(gate.GateError): gate.publish(self.args)
        (self.tree/"untracked").unlink()
        self.args.repo="other/release"
        with self.assertRaises(gate.GateError): gate.publish(self.args)
        self.assertEqual(self.creates,0)

    def test_existing_remote_branch_and_changed_base_are_blocked(self):
        self.remote["refs/heads/"+self.branch] = self.base
        with self.assertRaises(gate.GateError): gate.publish(self.args)
        del self.remote["refs/heads/"+self.branch]
        self.remote["refs/heads/integration"] = self.head
        with self.assertRaises(gate.GateError): gate.publish(self.args)

    def test_changed_docs_link_is_checked_in_the_approved_commit(self):
        (self.tree/"docs/guide.md").write_text("[Missing](missing.md)\n")
        gate.git(self.tree,"commit","-qam","broken link")
        with self.assertRaisesRegex(gate.GateError,"missing repository-relative link"):
            gate.checks(self.tree,self.base,gate.git(self.tree,"rev-parse","HEAD"))


if __name__ == "__main__":
    unittest.main()
