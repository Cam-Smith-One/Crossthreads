import test from "node:test";
import assert from "node:assert/strict";
import {voiceGain} from "../src/lib/voiceLevel.ts";

test("quiet presets stay audible, loud peaks retain headroom, and pauses do not change gain",()=>{
  assert.equal(voiceGain(new Float32Array(32)),1);
  assert.equal(voiceGain(new Float32Array(32).fill(.015)),4);
  const quiet=new Float32Array(32).fill(.06);
  assert.equal(voiceGain(quiet),voiceGain(new Float32Array([...quiet,...new Float32Array(200)])));
  quiet[3]=.95;
  assert.ok(voiceGain(quiet)*quiet[3]<=.941);
});
