import {liveSpeech,transcribeLocalSpeech} from "../api";
import {asBase64,captureLocalSpeech} from "./localSpeech";

export type FactorySpeechService="local"|"browser";

interface Recognition {
  lang:string;
  continuous:boolean;
  interimResults:boolean;
  onresult:((event:{results:ArrayLike<ArrayLike<{transcript:string}> & {isFinal?:boolean}>})=>void)|null;
  onend:(()=>void)|null;
  onstart:(()=>void)|null;
  onerror:((event:{error:string})=>void)|null;
  start():void;stop():void;abort():void;
}
function browserTurn(signal:AbortSignal,onListening:(finish:()=>void)=>void,onPartial:(text:string)=>void):Promise<string>{
  const speech=window as Window & {SpeechRecognition?:new()=>Recognition;webkitSpeechRecognition?:new()=>Recognition};
  const Engine=speech.SpeechRecognition || speech.webkitSpeechRecognition;
  if(!Engine)return Promise.reject(new Error("Browser speech recognition is unavailable."));
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason);return;}
    const session=new Engine();let text="";
    function finish(error?:Error){
      clearTimeout(timer);signal.removeEventListener("abort",abort);
      session.onend=session.onresult=session.onerror=session.onstart=null;
      session.abort();
      if(error)reject(error);else resolve(text.trim());
    }
    function abort(){finish(signal.reason);}
    let timer=window.setTimeout(()=>finish(new Error("The microphone did not start. Open this project in your system browser.")),12000);
    session.lang=navigator.language;session.continuous=false;session.interimResults=true;
    session.onstart=()=>{clearTimeout(timer);timer=window.setTimeout(()=>finish(),40000);onListening(()=>session.stop());};
    session.onresult=e=>{
      const rows=Array.from(e.results);
      text=rows.filter(row=>row.isFinal!==false).map(row=>row[0].transcript).join(" ");
      onPartial(rows.map(row=>row[0].transcript).join(" ").trim());
    };
    session.onend=()=>finish();
    session.onerror=e=>finish(e.error==="no-speech"?undefined:new Error("Browser speech failed ("+e.error+"). Check microphone access."));
    signal.addEventListener("abort",abort,{once:true});try{session.start();}catch(e){finish(e as Error);}
  });
}
export async function listen(service:FactorySpeechService,signal:AbortSignal,onListening:(finish:()=>void)=>void,onTranscribing:()=>void,onLevel:(level:number)=>void,onPartial:(text:string)=>void){
  if(service==="browser")return browserTurn(signal,onListening,onPartial);
  const id=crypto.randomUUID();
  const live = new AbortController();
  const stop=()=>live.abort(signal.reason);
  signal.addEventListener("abort",stop,{once:true});
  const request = (action: "start"|"append"|"finish"|"poll", pcm?: string) =>
    liveSpeech(id,action,AbortSignal.any([live.signal,AbortSignal.timeout(5000)]),pcm);
  let streaming=true;
  let queued=0;
  function fallback(){streaming=false;live.abort();}
  let chain:Promise<unknown> = request("start").catch(fallback);
  try {
    const wav=await captureLocalSpeech(signal,onListening,{
      endOnSilence:true,pauseSeconds:.85,trimSilence:true,onLevel,
      onChunk: audio=>{
        if(!streaming)return;
        if(queued>=16){fallback();return;}
        queued++;
        chain=chain.then(async()=>{
          if(streaming && !signal.aborted){
            const result=await request("append",asBase64(audio));
            signal.throwIfAborted();
            onPartial(result.text);
          }
        }).catch(fallback).finally(()=>queued--);
      },
    });
    signal.throwIfAborted();onTranscribing();
    await chain;
    if(streaming){
      try{
        let result=await request("finish");
        for(let i=0;!result.done && i<24;i++){
          await new Promise(resolve=>window.setTimeout(resolve,125));
          signal.throwIfAborted();
          result=await request("poll");
          onPartial(result.text);
        }
        if(result.done)return result.text.trim();
      }catch{signal.throwIfAborted();}
    }
    const result=await transcribeLocalSpeech(wav,signal);
    return result.text.trim();
  }catch(error){
    if(error instanceof DOMException && error.name==="NoSpeechError")return "";
    if(error instanceof Error && error.message.startsWith("No speech was recognized."))return "";
    throw error;
  } finally {
    live.abort();
    signal.removeEventListener("abort",stop);
    void liveSpeech(id,"cancel",AbortSignal.timeout(3000)).catch(()=>{});
  }
}
