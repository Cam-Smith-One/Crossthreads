import type {PocketVoice} from "@/lib/pocketVoices";
import {useCallback,useEffect,useRef,useState} from "react";
import {pocketTtsStatus} from "@/api";
import {SpeechOutput,type VoiceOutput} from "@/lib/speechOutput";

const preference="ct-voice-output";
export function useSpeechOutput(desktop:boolean,visible:boolean,onError:(message:string)=>void){
  const [saved,setSaved]=useState<VoiceOutput|undefined>(()=>{
    try{const value=localStorage.getItem(preference);return value==="system" || value==="pocket" ? value : undefined;}catch{return undefined;}
  });
  const [status,setStatus]=useState<"checking"|"ready"|"unavailable">(desktop?"checking":"unavailable");
  const [check,setCheck]=useState(0);
  useEffect(()=>{
    if(!desktop || typeof AudioContext==="undefined"){setStatus("unavailable");return;}
    const controller=new AbortController();
    const timer=setTimeout(()=>{controller.abort();setStatus("unavailable");},8000);
    pocketTtsStatus(controller.signal).then(r=>{if(!controller.signal.aborted)setStatus(r.available ? "ready":"unavailable");})
      .catch(()=>{if(!controller.signal.aborted)setStatus("unavailable");}).finally(()=>clearTimeout(timer));
    return ()=>{clearTimeout(timer);controller.abort();};
  },[desktop,check]);
  useEffect(()=>{
    if(!desktop || !visible || status!=="unavailable")return;
    const timer=setInterval(()=>{if(!document.hidden)setCheck(i=>i+1);},15000);
    return ()=>clearInterval(timer);
  },[desktop,visible,status]);
  const engine:VoiceOutput=desktop ? saved || (status==="ready"?"pocket":"system") : "system";
  const canSpeak=desktop && !saved && status==="checking" ? false : engine==="pocket" ? status==="ready" && typeof AudioContext!=="undefined" : "speechSynthesis" in window;
  const session=useRef<{controller:AbortController;player:SpeechOutput;end:Promise<void>}>();
  const [previewing,setPreviewing]=useState(false);
  const stop=useCallback(()=>{
    const active=session.current;
    session.current=undefined;
    active?.controller.abort();active?.player.close();setPreviewing(false);
  },[]);
  useEffect(()=>{
    const hide=()=>{if(document.hidden)stop();};
    document.addEventListener("visibilitychange",hide);
    return ()=>{document.removeEventListener("visibilitychange",hide);stop();};
  },[stop,engine]);
  const speak=useCallback((text:string,preview=false,voice?:PocketVoice)=>{
    if(!canSpeak)return Promise.resolve();
    if(preview)stop();
    const active=session.current || {controller:new AbortController(),player:new SpeechOutput(engine),end:Promise.resolve()};
    session.current=active;
    if(preview)setPreviewing(true);
    const end=active.end.then(()=>active.player.speak(text,active.controller.signal,voice)).catch(e=>{
      if(!active.controller.signal.aborted)onError(String(e).replace(/^Error:\s*/,""));
    }).finally(()=>{
      if(session.current===active && active.end===end){
        active.player.close();session.current=undefined;setPreviewing(false);
      }
    });
    active.end=end;
    return end;
  },[canSpeak,engine,onError,stop]);
  function choose(value:VoiceOutput){stop();setSaved(value);try{localStorage.setItem(preference,value);}catch{/* Optional preference. */}}
  return {engine,canSpeak,status,previewing,stop,speak,choose,refresh:()=>setCheck(i=>i+1)};
}
