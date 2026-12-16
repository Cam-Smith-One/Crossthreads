import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {speechWav,localSpeechSeconds} from "../src/lib/localSpeech.ts";

test("local speech encoder resamples mono audio and bounds the encoded HTTP request", () => {
  const data=speechWav(new Float32Array([1,1,1,-1,-1,-1]),48000);
  const view=new DataView(data.buffer);
  assert.equal(Buffer.from(data.subarray(0,4)).toString(),"RIFF");
  assert.equal(view.getUint16(20,true),1);
  assert.equal(view.getUint16(22,true),1);
  assert.equal(view.getUint32(24,true),16000);
  assert.equal(view.getUint16(34,true),16);
  assert.equal(view.getUint32(40,true),4);
  assert.equal(view.getInt16(44,true),32767);
  assert.equal(view.getInt16(46,true),-32768);
  const capped=speechWav(new Float32Array(16000*(localSpeechSeconds+2)),16000);
  assert.equal(capped.length,1280044);
  assert(Buffer.byteLength(JSON.stringify({op:"transcribe_local_speech",wav:Buffer.from(capped).toString("base64")}))<2*1024*1024);
  assert.throws(()=>speechWav(new Float32Array(),16000),/empty/);
});

test("worklet flushes a short recording on stop and auto-finishes once at the maximum", () => {
  let Recorder;
  const sent=[];
  class Processor {port={postMessage(samples){sent.push(samples.length);}}}
  runInNewContext(readFileSync(new URL("../public/local-speech-capture.js",import.meta.url),"utf8"),{
    AudioWorkletProcessor:Processor, sampleRate:16000,
    registerProcessor(name,ctor){assert.equal(name,"ct-local-speech-capture");Recorder=ctor;},
  });
  const short=new Recorder();short.process([[new Float32Array(128)]]);short.port.onmessage({data:"finish"});short.port.onmessage({data:"finish"});
  const full=new Recorder();
  assert.equal(full.process([[new Float32Array(640001)]]),false);
  assert.equal(full.process([[new Float32Array(128)]]),false);
  assert.deepEqual(sent,[128,640000]);
});
