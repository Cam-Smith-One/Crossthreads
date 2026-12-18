import test from "node:test";
import assert from "node:assert/strict";
import {timelineEntries} from "../src/lib/projectTimeline.ts";
const factory="factory-abcdef12";
function record(id,author,text,to="human",human=false){return {id,room:"project",ts:1740000000+id,author,text,to,human};}

test("adjacent same-task steps collapse while outputs, questions, blockers and decisions stay in order",()=>{
  const rows=[
    record(1,"lead","Task tk_ab for you: Check readme","worker"),
    record(2,factory,"[tk_ab] worker is implementing the brief in its own Git checkout."),
    record(3,"worker","The README links pass; the example still points to the old path.","lead"),
    record(4,factory,"[tk_ab] Running publication checks for the approved commit."),
    record(5,"you","Which file changed?","worker",true),
    record(6,"worker","tk_ab is done: Check readme\nChanged README.md","lead"),
    record(7,"reviewer","REQUEST_CHANGES rv_abc "+"a".repeat(40)+" tk_ab\nFix the path."),
    record(8,factory,"[tk_ab] Draft publication did not complete."),
  ];
  const entries=timelineEntries(rows);
  assert.deepEqual(entries.map(e=>[e.activity,e.messages.map(m=>m.id)]),[[true,[1,2]],[false,[3]],[true,[4]],[false,[5]],[false,[6]],[false,[7]],[false,[8]]]);
  assert.deepEqual(entries.flatMap(e=>e.messages),rows);
});

test("task, date and author boundaries keep unrelated progress independent",()=>{
  const rows=[
    record(1,factory,"[tk_ab] Running publication checks for the approved commit."),
    record(2,factory,"[tk_cd] Running publication checks for the approved commit."),
    {...record(3,factory,"[tk_cd] Running publication checks for the approved commit."),ts:1740000003+86400},
  ];
  assert.deepEqual(timelineEntries(rows).map(e=>[e.task,e.dayStart]),[["tk_ab",true],["tk_cd",false],["tk_cd",true]]);
});

test("agents talking among themselves collapse into one line, and anything for you stays out",()=>{
  const rows=[
    record(1,"you","Plan the onboarding change.","claude",true),
    record(2,"claude","Codex, take the first-run screen.","codex"),
    record(3,"codex","On it. Which file?","claude"),
    record(4,"claude","ui/src/pages/Home.tsx","codex"),
    record(5,"claude","Codex is on the first-run screen.","human"),
    record(6,"codex","Done, tests pass.","claude"),
  ];
  const entries=timelineEntries(rows);
  assert.deepEqual(entries.map(e=>[!!e.chatter,e.messages.map(m=>m.id)]),[[false,[1]],[true,[2,3,4]],[false,[5]],[false,[6]]]);
  assert.deepEqual(entries[1].participants,["claude","codex"]);
  assert.deepEqual(entries.flatMap(e=>e.messages),rows);
});
