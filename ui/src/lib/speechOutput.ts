import type {PocketVoice} from "./pocketVoices";
import {synthesizePocketSpeech} from "../api";
import {voiceGain} from "./voiceLevel";
import {speechSegments} from "./speechSegments";

export type VoiceOutput="pocket"|"system";

function systemSpeech(text:string,signal:AbortSignal,onPlayback?:()=>void):Promise<void>{
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason);return;}
    const line=new SpeechSynthesisUtterance(text);
    function finish(error?:Error){
      window.clearTimeout(timer);signal.removeEventListener("abort",abort);
      line.onend=null;line.onerror=null;line.onstart=null;
      if(error)reject(error);else resolve();
    }
    function abort(){finish(signal.reason);window.speechSynthesis.cancel();}
    const timer=window.setTimeout(()=>{finish(new Error("Spoken playback stopped responding."));window.speechSynthesis.cancel();},Math.min(180000,15000+text.length*140));
    line.onstart=()=>onPlayback?.();
    line.onend=()=>finish();
    line.onerror=()=>finish(new Error("Spoken playback is unavailable. Check your browser’s audio settings."));
    signal.addEventListener("abort",abort,{once:true});
    try{window.speechSynthesis.speak(line);}catch(e){finish(e as Error);}
  });
}

/** Web Audio decodes the daemon's bytes directly. No external audio URL or CSP exception is needed. */
export class SpeechOutput {
  private context?:AudioContext;
  private closed=false;
  constructor(readonly engine:VoiceOutput){}
  async prepare(){
    if(this.closed)throw new DOMException("Voice playback stopped","AbortError");
    if(this.engine==="system")return;
    if(!this.context)this.context=new AudioContext();
    if(this.context.state!=="running")await this.context.resume();
  }
  close(){
    this.closed=true;
    if(this.context && this.context.state!=="closed")void this.context.close().catch(()=>{});
  }
  async speak(text:string,signal:AbortSignal,voice?:PocketVoice,onPlayback?:()=>void){
    signal.throwIfAborted();
    if(this.engine==="system")return systemSpeech(text,signal,onPlayback);
    const lifetime=new AbortController();
    const cancel=()=>lifetime.abort(signal.reason);
    signal.addEventListener("abort",cancel,{once:true});
    const timeout=()=>window.setTimeout(()=>lifetime.abort(new Error("Pocket TTS did not finish in time. Check the local voice service.")),180000);
    let deadline=timeout();
    let rejectStop:(reason:unknown)=>void=()=>{};
    const stopped=new Promise<never>((_,reject)=>{rejectStop=reject;});
    const onStop=()=>{this.close();rejectStop(lifetime.signal.reason);};
    lifetime.signal.addEventListener("abort",onStop,{once:true});
    try{
      await Promise.race([this.prepare(),stopped]);
      const context=this.context!;
      for(const segment of speechSegments(text)){
        clearTimeout(deadline);deadline=timeout();
        lifetime.signal.throwIfAborted();
        const {wav}=await Promise.race([synthesizePocketSpeech(segment,lifetime.signal,voice),stopped]);
        lifetime.signal.throwIfAborted();
        const bytes=Uint8Array.from(atob(wav),ch=>ch.charCodeAt(0));
        const buffer=await Promise.race([context.decodeAudioData(bytes.buffer),stopped]);
        lifetime.signal.throwIfAborted();
        const source=context.createBufferSource();
        const gain=context.createGain();
        gain.gain.value=voiceGain(buffer.getChannelData(0));
        try{
          source.buffer=buffer;source.connect(gain);gain.connect(context.destination);
          await Promise.race([new Promise<void>(resolve=>{source.onended=()=>resolve();source.start();onPlayback?.();}),stopped]);
        }finally{
          source.onended=null;
          try{source.stop();}catch{/* Already finished. */}
          source.disconnect();gain.disconnect();
        }
      }
    }finally{
      clearTimeout(deadline);signal.removeEventListener("abort",cancel);lifetime.signal.removeEventListener("abort",onStop);
    }
  }
}
