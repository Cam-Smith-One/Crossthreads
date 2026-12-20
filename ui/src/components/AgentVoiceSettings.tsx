import {useEffect,useRef,useState} from "react";
import {getRooms,type RoomView} from "@/api";
import {agentVoiceKey,saveAgentVoice,pocketVoiceFor,pocketVoices,roleVoiceKey,savedPocketVoice,type VoiceRole} from "@/lib/pocketVoices";
import {SpeechOutput} from "@/lib/speechOutput";
import {projectAgentName} from "@/lib/projectAgents";
import {Picker} from "./Picker";
import {AgentMark} from "./AgentMark";
import {Button} from "./ui/button";

const roles:VoiceRole[]=["lead","worker","reviewer"];
const title=(value:string)=>value[0].toUpperCase()+value.slice(1);
export function AgentVoiceSettings(){
  const [rooms,setRooms]=useState<RoomView[]>([]),[room,setRoom]=useState(""),[address,setAddress]=useState("");
  const [notice,setNotice]=useState(""),[playing,setPlaying]=useState("");
  const [,refresh]=useState(0);
  const session=useRef<AbortController>();
  useEffect(()=>{
    let active=true;
    getRooms().then(list=>{if(active){setRooms(list);setRoom(list[0]?.room || "");}}).catch(()=>{if(active)setNotice("Project participants could not be loaded.");});
    return ()=>{active=false;session.current?.abort();};
  },[]);
  const selected=rooms.find(r=>r.room===room);
  const agents=[...new Set([...(selected?.agents.map(a=>a.name)||[]),...(selected?.tasks?.flatMap(t=>[t.owner,t.created_by])||[])])].filter(a=>a && !/^(human|you)$/.test(a));
  const agent=agents.includes(address)?address:agents[0];
  const agentRole=selected?.tasks?.some(t=>t.owner===agent)?"worker":selected?.tasks?.some(t=>t.created_by===agent)?"lead":undefined;
  function picker(label:string,key:string,who:string,role?:VoiceRole){
    const value=pocketVoiceFor(room,who,role,label);
    async function preview(){
      const stop=playing===key;
      session.current?.abort();setPlaying("");
      if(stop)return;
      const controller=new AbortController(),output=new SpeechOutput("pocket");
      session.current=controller;setPlaying(key);setNotice("");
      try{await output.speak("Hello. This is my voice for your project.",controller.signal,value);}
      catch(e){if(!controller.signal.aborted)setNotice("Voice preview unavailable. Check the local Pocket TTS service. "+String(e).replace(/^Error:\s*/,""));}
      finally{output.close();if(session.current===controller)setPlaying("");}
    }
    return <div key={key} className="flex flex-wrap items-center gap-3"><div className="flex flex-1 items-center justify-between gap-3"><span>{label}</span>
      <Picker label={label+" voice"} align="end" value={savedPocketVoice(key)||""} onChange={v=>{
        try{if(who)saveAgentVoice(room,who,label,v);else if(v)localStorage.setItem(key,v);else localStorage.removeItem(key);refresh(n=>n+1);setNotice("");}
        catch{setNotice("This browser could not save your voice choice.");}
      }} options={[{value:"",label:"Default"+(savedPocketVoice(key)?"":" · "+title(value))},...pocketVoices.map(v=>({value:v,label:title(v)}))]}/></div>
      <Button type="button" variant="outline" size="sm" aria-label={(playing===key?"Stop":"Preview")+" "+label+" voice"} onClick={preview}>{playing===key?"Stop":"Preview"}</Button></div>;
  }
  return <section className="space-y-4 rounded-xl border bg-card p-5"><h2 className="text-lg font-semibold">Pocket TTS voices</h2><p className="text-sm text-muted-foreground">Choose how agents sound on this device. Preview plays through your speakers with the microphone off.</p>
    {roles.map(role=>picker(title(role),roleVoiceKey(role),"",role))}
    <h3 className="border-t pt-4 font-medium">Project participants</h3>
    <div className="flex flex-wrap items-center gap-2">{rooms.length>0 && <Picker label="Project for voice settings" value={room} filter={rooms.length>7} onChange={v=>{setRoom(v);setAddress("");}} options={rooms.map(r=>({value:r.room,label:r.label}))}/>}
    {agent && <Picker label="Participant" value={agent} onChange={setAddress} options={agents.map(a=>({value:a,label:projectAgentName(room,a),detail:a,icon:<AgentMark agent={a}/>}))}/>}</div>
    {agent ? <>{picker(projectAgentName(room,agent),agentVoiceKey(room,agent),agent,agentRole)}</>:<p className="text-sm text-muted-foreground">Participants appear after they join a project.</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
