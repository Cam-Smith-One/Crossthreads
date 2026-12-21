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

test("silent permission prompts time out and a late microphone grant stops immediately", async () => {
  const {captureLocalSpeech}=await import("../src/lib/localSpeech.ts");
  let timeout, grant, closed=0, stopped=0;
  const originalNavigator=Object.getOwnPropertyDescriptor(globalThis,"navigator");
  const originalWindow=globalThis.window, originalContext=globalThis.AudioContext;
  try {
    globalThis.window={setTimeout(fn,ms){assert.equal(ms,12000);timeout=fn;return 1;},clearTimeout(){}};
    globalThis.AudioContext=class {state="running";resume(){return Promise.resolve();}close(){this.state="closed";closed++;return Promise.resolve();}};
    Object.defineProperty(globalThis,"navigator",{configurable:true,value:{mediaDevices:{getUserMedia(){return new Promise(resolve=>{grant=resolve;});}}}});
    const pending=captureLocalSpeech(new AbortController().signal,()=>assert.fail("capture started"));
    timeout();
    await assert.rejects(pending,/permission prompt did not respond/);
    grant({getTracks:()=>[{stop(){stopped++;}}]});
    await Promise.resolve();
    assert.equal(closed,1);assert.equal(stopped,1);
    for(const stage of ["resume","worklet"]){
      globalThis.AudioContext.prototype.resume=()=>stage==="resume"?new Promise(()=>{}):Promise.resolve();
      globalThis.AudioContext.prototype.audioWorklet={addModule:()=>new Promise(()=>{})};
      const startup=captureLocalSpeech(new AbortController().signal,()=>assert.fail("capture started"));
      grant({getTracks:()=>[{stop(){stopped++;}}]});
      await new Promise(resolve=>setImmediate(resolve));
      timeout();
      await assert.rejects(startup,/Microphone audio did not start/);
    }
    assert.equal(closed,3);assert.equal(stopped,3);
  } finally {
    if(originalNavigator)Object.defineProperty(globalThis,"navigator",originalNavigator);else delete globalThis.navigator;
    if(originalWindow===undefined)delete globalThis.window;else globalThis.window=originalWindow;
    if(originalContext===undefined)delete globalThis.AudioContext;else globalThis.AudioContext=originalContext;
  }
});

test("hands-free capture ends after a sentence and skips quiet turns", () => {
  let Recorder;
  const sent=[];
  class Processor {port={postMessage(value){sent.push(value);}}}
  runInNewContext(readFileSync(new URL("../public/local-speech-capture.js",import.meta.url),"utf8"),{
    AudioWorkletProcessor:Processor, sampleRate:16000,registerProcessor(_,ctor){Recorder=ctor;},
  });
  const listen=()=>new Recorder({processorOptions:{endOnSilence:true}});
  const feed=(recorder,seconds,level)=>{
    const frame=new Float32Array(128).fill(level);
    for(let i=0;i<Math.ceil(seconds*16000/frame.length);i++) recorder.process([[frame]]);
  };
  const talk=listen();
  feed(talk,.5,.001);feed(talk,.4,.03);feed(talk,.65,.001);
  assert.equal(sent.length,0);
  feed(talk,.3,.04);feed(talk,1.35,.001);
  assert.equal(sent.length,1);
  assert(sent[0].length<3.2*16000);
  const idle=listen();feed(idle,1,.001);feed(idle,.025,.07);feed(idle,12,.001);
  assert.equal(sent[1],"no-speech");
  const quietSpeech=listen();feed(quietSpeech,.4,.0004);feed(quietSpeech,.45,.0025);feed(quietSpeech,1.35,.0004);
  assert.equal(sent.length,3);
  assert(sent[2].length>0,"quiet speech should reach transcription");
  const meter=new Recorder({processorOptions:{reportLevel:true}});
  feed(meter,.25,.02);
  assert(sent.length>=5);
  assert(sent.slice(3).every(message => Math.abs(message.level-.02)<.00001));

  const faster=new Recorder({processorOptions:{endOnSilence:true,pauseSeconds:.85,trimSilence:true}});
  const before=sent.length;
  feed(faster,2,.0004);feed(faster,.5,.02);feed(faster,.95,.0004);
  assert.equal(sent.length,before+1,"factory capture should end before the default 1.25s pause");
  assert(sent[before].length<1.15*16000,"factory transcription receives the spoken turn with brief padding");

  const streaming=new Recorder({processorOptions:{streamAudio:true}});
  const start=sent.length;
  feed(streaming,.2,.02);
  assert(sent[start].audio.length>0,"a chunk is available before capture stops");
  streaming.port.onmessage({data:"finish"});
  const parts=sent.slice(start,-1);
  assert.equal(parts.reduce((length,part)=>length+part.audio.length,0),sent.at(-1).length);
});
