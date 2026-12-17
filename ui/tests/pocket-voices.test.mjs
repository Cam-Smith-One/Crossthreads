import test from "node:test";
import assert from "node:assert/strict";
import {agentVoiceKey,roleVoiceKey,pocketVoiceFor} from "../src/lib/pocketVoices.ts";
test("project voice override takes priority over role; corrupt presets fall back",()=>{
  const values=new Map();
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>values.get(k)}});
  try{
    assert.equal(pocketVoiceFor("one","codex-1234"),"cosette");
    values.set(roleVoiceKey("worker"),"azelma");
    values.set(agentVoiceKey("one","ada"),"fantine");
    assert.equal(pocketVoiceFor("one","ada","worker"),"fantine");
    assert.equal(pocketVoiceFor("two","ada","worker"),"azelma");
    values.set(roleVoiceKey("worker"),"invalid");
    assert.equal(pocketVoiceFor("two","ada","worker"),"cosette");
  }finally{delete globalThis.localStorage;}
});
test("a named participant carries its selection across runs in the same project",async()=>{
  const {saveAgentVoice}=await import("../src/lib/pocketVoices.ts");
  const values=new Map();
  Object.defineProperty(globalThis,"localStorage",{configurable:true,value:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v)}});
  try{
    saveAgentVoice("one","codex-abc12345","Ada","eponine");
    assert.equal(values.get(agentVoiceKey("one","codex-abc12345")),"eponine");
    assert.equal(pocketVoiceFor("one","ada-fedcba12","worker","Ada"),"eponine");
    assert.equal(pocketVoiceFor("two","ada-fedcba12","worker","Ada"),"cosette");
    assert.equal(pocketVoiceFor("one","iris-12345678"),pocketVoiceFor("one","iris-bbbbbbbb"));
    assert(new Set(["iris","jane","sue","mira","ada"].map(a=>pocketVoiceFor("two",a))).size>1);
  }finally{delete globalThis.localStorage;}
});
