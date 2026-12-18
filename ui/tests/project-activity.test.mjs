import test from "node:test";
import assert from "node:assert/strict";
import {projectActivity} from "../src/lib/projectActivity.ts";

test("a publication receipt links its real draft and lists only the checks actually reported",()=>{
  const text="[tk_abcd] Completed the independent review of 2a988ff62384. Draft: https://github.com/Cam-Smith-One/Crossthreads/pull/47\nVerified checks: git diff --check, Changed documentation is UTF-8 text";
  const item=projectActivity("factory-2eb255a0",text,false);
  assert.equal(item.pull,"https://github.com/Cam-Smith-One/Crossthreads/pull/47");
  assert.deepEqual(item.checks,["git diff --check","Changed documentation is UTF-8 text"]);
  assert.equal(item.commit,"2a988ff62384");
  assert.equal(projectActivity("researcher",text,false),undefined);
});

test("requests, decisions and worker results stay distinct from finished publication",()=>{
  const head="a".repeat(40), first="APPROVE rv_abc "+head+" tk_abc";
  assert.equal(projectActivity("you","Review task tk_abc: Write docs. Read the committed changes from "+head+" to "+head+" in /checkout",true).state,"waiting");
  const review=projectActivity("reviewer",first+"\n"+first+"\nREADME inspected.",false);
  assert.equal(review.summary,"README inspected.");
  assert.equal(review.commit,head);
  assert.equal(projectActivity("worker","tk_abc is done: Write docs\nChanged README.",false).title,"Returned the result");
  assert.equal(projectActivity("factory-abcdef12","[tk_abc] Draft publication did not complete. Check the project.",false).state,"blocked");
  assert.equal(projectActivity("writer","I opened a draft yesterday.",false),undefined);
});
