import { microphonePreference } from "./speechService.ts";

const rate = 16000;
export const localSpeechSeconds = 40;

/** Standard mono PCM16 WAV. Use the actual context rate if the device chose its native rate. */
export function speechWav(samples:Float32Array, inputRate:number):Uint8Array {
  if (!Number.isFinite(inputRate) || inputRate<=0) throw new Error("Invalid microphone sample rate.");
  const length=Math.min(rate*localSpeechSeconds,Math.floor(samples.length*rate/inputRate));
  if (!length) throw new Error("The recording was empty. Try speaking again.");
  const bytes=new Uint8Array(44+length*2);
  const view=new DataView(bytes.buffer);
  const tag=(offset:number,text:string)=>{for(let i=0;i<text.length;i++)view.setUint8(offset+i,text.charCodeAt(i));};
  tag(0,"RIFF");view.setUint32(4,bytes.length-8,true);tag(8,"WAVE");tag(12,"fmt ");
  view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
  view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
  tag(36,"data");view.setUint32(40,length*2,true);
  for (let i=0;i<length;i++) {
    const start=i*inputRate/rate, end=(i+1)*inputRate/rate;
    let sum=0;
    for(let j=Math.floor(start);j<Math.ceil(end);j++) sum+=(samples[j]||0)*(Math.min(end,j+1)-Math.max(start,j));
    const value=Math.max(-1,Math.min(1,sum/(end-start)));
    view.setInt16(44+i*2,Math.round(value*(value<0?32768:32767)),true);
  }
  return bytes;
}
export function asBase64(bytes:Uint8Array) {
  const chunks=[];
  for(let i=0;i<bytes.length;i+=8192)chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
  return btoa(chunks.join(""));
}

/** Open the microphone only from an explicit user gesture, and release it before transcription. */
export async function captureLocalSpeech(signal:AbortSignal, onReady:(stop:()=>void)=>void, options:{endOnSilence?:boolean; onLevel?:(level:number)=>void; pauseSeconds?:number; trimSilence?:boolean; onChunk?:(audio:Uint8Array)=>void}={}):Promise<string> {
  const abort=()=>new DOMException("Dictation cancelled","AbortError");
  if(signal.aborted)throw abort();
  let context:AudioContext;
  try {context=new AudioContext({sampleRate:rate});}catch{context=new AudioContext();}
  let stream:MediaStream|undefined;
  let node:AudioWorkletNode|undefined;
  let timer:number|undefined, flushTimer:number|undefined, permissionTimer:number|undefined;
  let abandoned=false;
  let rejectAudio:((reason:Error)=>void)|undefined;
  const release=()=>{
    stream?.getTracks().forEach(track=>track.stop());
    if(node){node.port.onmessage=null;node.port.close();node.disconnect();}
    window.clearTimeout(timer);window.clearTimeout(flushTimer);window.clearTimeout(permissionTimer);
    if(context.state!=="closed")void context.close().catch(()=>{});
  };
  const cancel=()=>{rejectAudio?.(abort());release();};
  signal.addEventListener("abort",cancel,{once:true});
  try {
    // Resume while the original microphone gesture is active (including on WebKit).
    const resumed=context.resume();
    void resumed.catch(()=>{});
    const deviceId = microphonePreference();
    const requested=navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,autoGainControl:true,
      ...(deviceId ? {deviceId:{exact:deviceId}} : {})},video:false}).then(media=>{
      if(abandoned || signal.aborted){media.getTracks().forEach(track=>track.stop());throw abort();}
      // Retain the stream before resolving so even a timeout racing this microtask closes it.
      stream=media;
      return media;
    },error=>{
      if(deviceId && ["NotFoundError","OverconstrainedError"].includes(error?.name))throw new Error("The selected microphone is unavailable. Choose another in Settings → Voices.");
      throw error;
    });
    const startupDeadline=new Promise<never>((_,reject)=>{
      rejectAudio=reject;
      permissionTimer=window.setTimeout(()=>reject(new Error(stream ? "Microphone audio did not start. Try again or open this project in your system browser." : "The microphone permission prompt did not respond. Allow microphone access or open this project in your system browser.")),12000);
    });
    [stream]=await Promise.race([Promise.all([requested,resumed]),startupDeadline]);
    if(signal.aborted)throw abort();
    await Promise.race([context.audioWorklet.addModule("/local-speech-capture.js?v=4"),startupDeadline]);
    window.clearTimeout(permissionTimer);
    if(signal.aborted)throw abort();
    const source=context.createMediaStreamSource(stream);
    node=new AudioWorkletNode(context,"ct-local-speech-capture",{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1],channelCount:1,channelCountMode:"explicit",processorOptions:{endOnSilence:options.endOnSilence === true,reportLevel:!!options.onLevel,pauseSeconds:options.pauseSeconds,trimSilence:options.trimSilence,streamAudio:!!options.onChunk}});
    const capture=node;
    const samples=await new Promise<Float32Array>((resolve,reject)=>{
      rejectAudio=reject;
      let stopping=false;
      const stop=()=>{
        if(stopping)return;
        stopping=true;
        capture.port.postMessage("finish");
        flushTimer=window.setTimeout(()=>reject(new Error("The microphone stopped responding. Try recording again.")),1800);
      };
      capture.port.onmessage=e=>{
        if(e.data === "no-speech") reject(new DOMException("No speech detected.","NoSpeechError"));
        else if (typeof e.data?.level === "number") options.onLevel?.(e.data.level);
        else if (e.data?.audio instanceof Float32Array) options.onChunk?.(speechWav(e.data.audio,context.sampleRate).subarray(44));
        else resolve(e.data as Float32Array);
      };
      capture.onprocessorerror=()=>reject(new Error("The microphone capture failed."));
      stream!.getAudioTracks()[0]?.addEventListener("ended",stop,{once:true});
      const silent=context.createGain();silent.gain.value=0;
      source.connect(capture);capture.connect(silent);silent.connect(context.destination);
      timer=window.setTimeout(stop,localSpeechSeconds*1000);
      onReady(stop);
    });
    if(signal.aborted)throw abort();
    return asBase64(speechWav(samples,context.sampleRate));
  } finally {
    abandoned=true;
    signal.removeEventListener("abort",cancel);
    release();
  }
}
