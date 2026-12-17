import {transcribeLocalSpeech} from "../api";
import {captureLocalSpeech} from "./localSpeech";

export type FactorySpeechService="local"|"browser";

export function say(text:string,signal:AbortSignal):Promise<void>{
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason);return;}
    const line=new SpeechSynthesisUtterance(text);
    function finish(error?:Error){
      window.clearTimeout(timer);signal.removeEventListener("abort",abort);
      line.onend=null;line.onerror=null;
      if(error)reject(error);else resolve();
    }
    function abort(){finish(signal.reason);window.speechSynthesis.cancel();}
    const timer=window.setTimeout(()=>{finish(new Error("Spoken playback stopped responding."));window.speechSynthesis.cancel();},Math.min(180000,15000+text.length*140));
    line.onend=()=>finish();
    line.onerror=()=>finish(new Error("Spoken playback is unavailable. Check your browser’s audio settings."));
    signal.addEventListener("abort",abort,{once:true});
    try{window.speechSynthesis.speak(line);}catch(e){finish(e as Error);}
  });
}

interface Recognition {
  lang:string;
  continuous:boolean;
  interimResults:boolean;
  onresult:((event:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void)|null;
  onend:(()=>void)|null;
  onstart:(()=>void)|null;
  onerror:((event:{error:string})=>void)|null;
  start():void;abort():void;
}
function browserTurn(signal:AbortSignal,onListening:()=>void):Promise<string>{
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
    session.lang=navigator.language;session.continuous=false;session.interimResults=false;
    session.onstart=()=>{clearTimeout(timer);timer=window.setTimeout(()=>finish(),40000);onListening();};
    session.onresult=e=>{text=Array.from(e.results,row=>row[0].transcript).join(" ");};
    session.onend=()=>finish();
    session.onerror=e=>finish(e.error==="no-speech"?undefined:new Error("Browser speech failed ("+e.error+"). Check microphone access."));
    signal.addEventListener("abort",abort,{once:true});try{session.start();}catch(e){finish(e as Error);}
  });
}
export async function listen(service:FactorySpeechService,signal:AbortSignal,onListening:()=>void,onTranscribing:()=>void){
  if(service==="browser")return browserTurn(signal,onListening);
  try{
    const wav=await captureLocalSpeech(signal,onListening,{endOnSilence:true});
    signal.throwIfAborted();onTranscribing();
    const result=await transcribeLocalSpeech(wav,signal);
    return result.text.trim();
  }catch(e){if(e instanceof DOMException && e.name==="NoSpeechError")return "";throw e;}
}
