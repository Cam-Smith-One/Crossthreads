import {transcribeLocalSpeech} from "../api";
import {captureLocalSpeech} from "./localSpeech";

export type FactorySpeechService="local"|"browser";

interface Recognition {
  lang:string;
  continuous:boolean;
  interimResults:boolean;
  onresult:((event:{results:ArrayLike<ArrayLike<{transcript:string}>>})=>void)|null;
  onend:(()=>void)|null;
  onstart:(()=>void)|null;
  onerror:((event:{error:string})=>void)|null;
  start():void;stop():void;abort():void;
}
function browserTurn(signal:AbortSignal,onListening:(finish:()=>void)=>void):Promise<string>{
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
    session.onstart=()=>{clearTimeout(timer);timer=window.setTimeout(()=>finish(),40000);onListening(()=>session.stop());};
    session.onresult=e=>{text=Array.from(e.results,row=>row[0].transcript).join(" ");};
    session.onend=()=>finish();
    session.onerror=e=>finish(e.error==="no-speech"?undefined:new Error("Browser speech failed ("+e.error+"). Check microphone access."));
    signal.addEventListener("abort",abort,{once:true});try{session.start();}catch(e){finish(e as Error);}
  });
}
export async function listen(service:FactorySpeechService,signal:AbortSignal,onListening:(finish:()=>void)=>void,onTranscribing:()=>void,onLevel:(level:number)=>void){
  if(service==="browser")return browserTurn(signal,onListening);
  try{
    const wav=await captureLocalSpeech(signal,onListening,{endOnSilence:true,pauseSeconds:.85,trimSilence:true,onLevel});
    signal.throwIfAborted();onTranscribing();
    const result=await transcribeLocalSpeech(wav,signal);
    return result.text.trim();
  }catch(error){
    if(error instanceof DOMException && error.name==="NoSpeechError")return "";
    if(error instanceof Error && error.message.startsWith("No speech was recognized."))return "";
    throw error;
  }
}
