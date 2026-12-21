import {pocketVoiceFor,type PocketVoice,type VoiceRole} from "./pocketVoices";
import {factoryRuns,factoryVoiceTurn,getTaskMessages,startFactoryRun,type FactoryBrief,type FactoryRunSummary} from "../api";
import {SpeechOutput,type VoiceOutput} from "./speechOutput";
import {listen,type FactorySpeechService} from "./factoryCallAudio";
import {workerConsultationOpen} from "./factoryConversation";
import {taskRoomLink} from "./reviewConversation";

type Setup=Omit<FactoryBrief,"brief"|"request_id">;
type Call={active:boolean;room:string;status:string;draft:string;task?:string;run?:string;launching?:boolean;mic:boolean};
const idle:Call={active:false,room:"",status:"",draft:"",mic:false};
let state=idle;
let controller:AbortController|undefined;
let generation=0;
const subscribers=new Set<()=>void>();
export const factoryCallSnapshot=()=>state;
export function subscribeFactoryCall(fn:()=>void){subscribers.add(fn);return ()=>{subscribers.delete(fn);};}
function update(next:Partial<Call>){state={...state,...next};subscribers.forEach(fn=>fn());}
export function endFactoryCall(){
  if(!controller)return;
  controller.abort();controller=undefined;
  update({active:false,mic:false,status:state.run?"Call ended. The factory run continues in its task.":state.launching?"Call ended while the confirmed request was being delivered. Check the project task list for the run.":"Call ended."});
  window.dispatchEvent(new CustomEvent("ct-voice-busy",{detail:false}));
}
export function dismissFactoryCall(){if(!controller){generation++;update(idle);}}
function sleep(signal:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    signal.throwIfAborted();const abort=()=>{clearTimeout(timer);reject(signal.reason);};
    const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},1500);
    signal.addEventListener("abort",abort,{once:true});
  });
}
export function callCommand(words:string){return words.normalize("NFKC").trim().toLocaleLowerCase().replace(/[.!?,]+$/,"").trim();}
const closing=new Set(["end call","end the call","hang up","cancel call"]);
export async function startFactoryCall(setup:Setup,service:FactorySpeechService,existingBrief:string,onReady?: (task:string)=>Promise<boolean>,output:VoiceOutput="system"){
  if(controller)return;
  const current=new AbortController(),signal=current.signal;
  const playback=new SpeechOutput(output);
  controller=current;
  const ownGeneration=++generation;
  let allowedHash=location.hash;
  const leave=()=>{if(location.hash!==allowedHash)endFactoryCall();};
  const hide=()=>{if(document.hidden)endFactoryCall();};
  window.addEventListener("hashchange",leave);window.addEventListener("pagehide",endFactoryCall);document.addEventListener("visibilitychange",hide);
  window.dispatchEvent(new CustomEvent("ct-voice-busy",{detail:true}));
  update({...idle,active:true,room:setup.room});
  const sayLine=async(text:string,voice?:PocketVoice)=>{signal.throwIfAborted();update({status:text,mic:false});await playback.speak(text,signal,voice);};
  const hear=async()=>{
    for(let attempt=0;attempt<3;attempt++){
      signal.throwIfAborted();update({status:"Opening microphone…",mic:false});
      const text=await listen(service,signal,()=>update({status:"Listening…",mic:true}),()=>update({status:"Transcribing on this Mac…",mic:false}));
      signal.throwIfAborted();update({mic:false});
      if(closing.has(callCommand(text))){endFactoryCall();signal.throwIfAborted();}
      if(text)return text;
      if(attempt===0)await sayLine("I didn’t hear you. Speak after the microphone opens.");
    }
    throw new Error("No words were detected. Use Microphone check to see which input Crossthreads hears.");
  };
  async function deliver<T>(operation:()=>Promise<T>){
    try{return await operation();}
    catch(error){
      signal.throwIfAborted();
      if(!/network|failed to fetch|load failed|unreachable|malformed|timed out|connection|HTTP 5\d\d/i.test(String(error)))throw error;
      update({status:"Reconnecting and checking the same request…"});await sleep(signal);
      return operation();
    }
  }
  const snapshot=async()=>{
    signal.throwIfAborted();
    const result=await factoryRuns(setup.room,state.task,state.run,signal);
    signal.throwIfAborted();
    const run=result.runs.find(r=>r.id===state.run && (!state.task || r.task===state.task));
    if(!run || run.status!=="running")throw new Error(run?.status==="finished"?"This factory run finished.":"The run is unavailable or stopped. Check the task discussion.");
    return run;
  };
  try{
    let brief=existingBrief.trim();
    for(;;){
      if(!brief){await sayLine("What would you like "+setup.lead+" to build?");brief=await hear();}
      update({draft:brief});
      if(new TextEncoder().encode(brief).length>8000)throw new Error("Shorten the brief to 8,000 UTF-8 bytes.");
      await sayLine("Your brief is: "+brief+". "+setup.lead+" will delegate to "+setup.worker+". After independent review, this run can execute checks, push the branch and open a draft pull request against "+setup.expected_base+". Say “confirm factory run” to authorize this, or say “change brief”.");
      const answer=callCommand(await hear());
      if(answer==="confirm factory run" || answer==="confirm the factory run")break;
      if(answer==="change brief" || answer==="replace brief")brief="";
      else await sayLine("The run has not started.");
    }
    signal.throwIfAborted();update({status:"Starting your confirmed run…",launching:true});
    const request={...setup,brief,voice_handoff:true};
    const storageKey="ct-factory-attempt:"+setup.room, payload=JSON.stringify(request);
    let requestId=crypto.randomUUID();
    try{
      const previous=JSON.parse(sessionStorage.getItem(storageKey) || "null");
      if(previous?.payload===payload && typeof previous.id==="string")requestId=previous.id;
      sessionStorage.setItem(storageKey,JSON.stringify({payload,id:requestId}));
    }catch{/* Storage is optional. */}
    const {id}=await deliver(()=>startFactoryRun({...request,request_id:requestId}));
    if(id)try{sessionStorage.removeItem(storageKey);}catch{/* Storage is optional. */}
    if(signal.aborted && id && generation===ownGeneration)update({run:id,draft:"",launching:false,status:"Call ended. The confirmed factory run was accepted and will appear in project tasks."});
    signal.throwIfAborted();if(!id)throw new Error("The factory did not return a run ID.");
    update({run:id,draft:"",launching:false});await sayLine("The run has started. I’ll open the task when "+setup.lead+" assigns it.");
    let run:FactoryRunSummary;
    for(;;){
      run=await snapshot();
      if(run.task && (!onReady || await onReady(run.task))){signal.throwIfAborted();break;}
      await sleep(signal);
    }
    const task=run.task!;
    allowedHash=taskRoomLink(setup.room,task);update({task});
    location.hash=allowedHash;
    let last=0;
    async function replies(author:string){
      const rows=await getTaskMessages(setup.room,task);
      signal.throwIfAborted();
      return rows.filter(m=>m.room===setup.room && !m.human && m.author===author && !m.device && m.to==="human" && m.id>last).sort((a,b)=>a.id-b.id);
    }
    async function play(author:string,display:string,role:VoiceRole){
      const rows=await replies(author);
      for(const m of rows){
        last=m.id;
        const content=m.text.replace(/^\[tk_[a-f\d]+\]\s*/i,"");
        await sayLine(display+". "+content,pocketVoiceFor(setup.room,author,role,display));
      }
      return rows.length>0;
    }
    let announced=false;
    let greetingRead=false;
    for(;;){
      run=await snapshot();
      if(run.record?.lead && !greetingRead){
        greetingRead=await play(run.record.lead,setup.lead,"lead");
        if(!greetingRead && run.voice_greeting){await sayLine(setup.lead+". "+run.voice_greeting,pocketVoiceFor(setup.room,run.record.lead,"lead",setup.lead));greetingRead=true;}
      }
      if(workerConsultationOpen(run))break;
      if(["returning","returned","expired"].includes(run.voice_phase || ""))throw new Error("The worker consultation has closed.");
      if(!announced){update({status:setup.worker+" is implementing the brief. The microphone is off."});announced=true;}
      await sleep(signal);
    }
    const worker=run.record!.worker, lead=run.record!.lead;
    await sayLine(setup.worker+" is ready. Say “switch to "+setup.worker+"” to join the worker, or “return to lead” to continue review.");
    const leadCommands=new Set(["return to lead","return to the lead","return to "+callCommand(setup.lead),"switch to "+callCommand(setup.lead),"back to "+callCommand(setup.lead),"go back to "+callCommand(setup.lead)]);
    const workerCommands=new Set(["switch to codex","switch to code x","talk to codex","talk to code x","switch to worker","switch to the worker","switch to "+callCommand(setup.worker),"talk to "+callCommand(setup.worker)]);
    let joined=false;
    for(;;){
      if(!workerConsultationOpen(await snapshot()))throw new Error("The worker consultation has closed.");
      let verifying=false,watching=true;
      const monitor=window.setInterval(async()=>{
        if(verifying || signal.aborted)return;
        verifying=true;
        try{if(!workerConsultationOpen(await snapshot()))throw new Error("The worker consultation closed. The microphone is off.");}
        catch(e){if(watching && !signal.aborted){update({status:String(e).replace(/^Error:\s*/,"")});current.abort();}}
        finally{verifying=false;}
      },2500);
      let turn:string;
      try{turn=await hear();}finally{watching=false;clearInterval(monitor);}
      const cmd=callCommand(turn);
      if(!joined && workerCommands.has(cmd)){joined=true;await sayLine("You’re speaking with "+setup.worker+". Ask a question, or say return to lead.");continue;}
      const returning=leadCommands.has(cmd);
      if(!joined && !returning){await sayLine("Say switch to "+setup.worker+" or return to lead.");continue;}
      update({draft:turn});
      if(!workerConsultationOpen(await snapshot()))throw new Error("The worker consultation has closed. Your turn is saved.");
      const action=returning?"return":"ask";
      // Only an answer delivered after this turn can complete it.
      const preceding=await getTaskMessages(setup.room,task,undefined,1);
      signal.throwIfAborted();
      last=Math.max(last,...preceding.map(row=>row.id));
      const turnId=crypto.randomUUID();
      const receipt=await deliver(()=>factoryVoiceTurn(setup.room,id,task,action,turn,turnId));
      signal.throwIfAborted();if(receipt.id!==id)throw new Error("The turn receipt did not match this run.");
      update({draft:"",status:"Waiting for "+(returning?setup.lead:setup.worker)+"…"});
      for(;;){
        if(await play(returning?lead:worker,returning?setup.lead:setup.worker,returning?"lead":"worker"))break;
        const pending=await snapshot();
        if(!returning && !workerConsultationOpen(pending))throw new Error("The worker consultation has closed.");
        await sleep(signal);
      }
      if(returning){await sayLine("The conversation is back with "+setup.lead+". Review will continue in this task.");break;}

    }
  }catch(error){
    if(!signal.aborted)update({status:(state.launching?"Call ended before the run receipt arrived. Check project tasks. ":"Call ended. ")+String(error).replace(/^Error:\s*/,""),mic:false});
  }finally{
    playback.close();
    window.removeEventListener("hashchange",leave);window.removeEventListener("pagehide",endFactoryCall);document.removeEventListener("visibilitychange",hide);
    if(controller===current){current.abort();controller=undefined;update({active:false,mic:false});}
    if(!controller)window.dispatchEvent(new CustomEvent("ct-voice-busy",{detail:false}));
  }
}
