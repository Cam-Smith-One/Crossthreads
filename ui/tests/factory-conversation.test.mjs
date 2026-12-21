import test from "node:test";
import assert from "node:assert/strict";
import {workerConsultationOpen,consultationAction,factoryRoleActivity} from "../src/lib/factoryConversation.ts";

test("worker participation requires an opted-in live run, both exact aliases and an unexpired worker window",()=>{
  const run={voice_handoff:true,voice_phase:"worker",voice_until:101,status:"running",record:{worker:"ada-abc",lead:"mira-abc"}};
  assert(workerConsultationOpen(run,100000));
  for(const change of [{voice_handoff:false},{voice_phase:"waiting_worker"},{voice_phase:"returning"},{status:"stopped"},{voice_until:null},{record:{lead:"mira"}}])
    assert.equal(workerConsultationOpen({...run,...change},100000),false);
  assert.equal(workerConsultationOpen(run,101000),false);
});
test("a standalone spoken return command is explicit; questions about returning stay questions",()=>{
  assert.equal(consultationAction("Please return to the lead."),"return");
  assert.equal(consultationAction("When should we return to the lead?"),"ask");
});

test("factory activity makes the exact review and draft receipt visible by role",()=>{
  const record={lead:"mira",worker:"ada",reviewer:"bea",head:"commit",verdict:"approved",url:"https://github.com/a/b/pull/1"};
  const agents=factoryRoleActivity({record,task:"tk_1",status:"finished"});
  assert.deepEqual(agents.map(({agent,status})=>[agent,status]),[
    ["mira","Draft PR opened"],["ada","Commit ready"],["bea","Approved commit"],
  ]);
});
