import {pocketVoiceFor,type PocketVoice,type VoiceRole} from "./pocketVoices";
import {factoryRuns,factoryVoiceTurn,getTaskMessages,startFactoryRun,type FactoryBrief,type FactoryRunSummary} from "../api";
import {SpeechOutput,type VoiceOutput} from "./speechOutput";
import {listen,type FactorySpeechService} from "./factoryCallAudio";
import {workerConsultationOpen} from "./factoryConversation";
import {taskRoomLink} from "./reviewConversation";

type Setup=Omit<FactoryBrief,"brief"|"request_id">;
type Phase = "waiting" | "opening" | "listening" | "transcribing" | "preparing" | "speaking";
type Decision = "confirm" | "change";
const noSpeech = "No words were detected. Use Microphone check to see which input Crossthreads hears.";
type Call={active:boolean;room:string;status:string;draft:string;task?:string;run?:string;launching?:boolean;
  phase:Phase; level?:number; transcript?:string; caption?:string; confirmation?:string; confirmationReady?:boolean};
const idle:Call={active:false,room:"",status:"",draft:"",phase:"waiting"};
let state=idle;
let controller:AbortController|undefined;
let finishTurn:(()=>void)|undefined;
let skipAudio:(()=>void)|undefined;
let confirmationAction:((decision:Decision)=>void)|undefined;
export function chooseFactoryConfirmation(decision:Decision){confirmationAction?.(decision);}
export function finishFactoryTurn(){finishTurn?.();}
export function skipFactoryAudio(){skipAudio?.();}
let generation=0;
const subscribers=new Set<()=>void>();
export const factoryCallSnapshot=()=>state;
export function subscribeFactoryCall(fn:()=>void){subscribers.add(fn);return ()=>{subscribers.delete(fn);};}
function update(next:Partial<Call>){state={...state,...next};subscribers.forEach(fn=>fn());}
export function endFactoryCall(){
  if(!controller)return;
  controller.abort();controller=undefined;
  update({active:false,phase:"waiting",level:undefined,status:state.run?"Call ended. The factory run continues in its task.":state.launching?"Call ended while the confirmed request was being delivered. Check the project task list for the run.":"Call ended."});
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
export function resumeFactoryAudio(room:string,run:FactoryRunSummary,service:FactorySpeechService,output:VoiceOutput,display:(name:string)=>string){
  if(!run.task || !run.record || !workerConsultationOpen(run))return;
  const {lead,worker,reviewer}=run.record;
  return factoryAudio({room,project:"",lead:display(lead),worker:display(worker),reviewer:display(reviewer)},service,"",undefined,output,{id:run.id,task:run.task});
}
export function startFactoryCall(setup:Setup,service:FactorySpeechService,existingBrief:string,onReady?: (task:string)=>Promise<boolean>,output:VoiceOutput="system"){
  return factoryAudio(setup,service,existingBrief,onReady,output);
}
async function factoryAudio(setup:Setup,service:FactorySpeechService,existingBrief:string,onReady:((task:string)=>Promise<boolean>)|undefined,output:VoiceOutput,resume?:{id:string;task:string}){
  if(controller)return;
  const current=new AbortController(),signal=current.signal;
  let playback=new SpeechOutput(output);
  controller=current;
  const ownGeneration=++generation;
  let allowedHash=location.hash;
  const leave=()=>{if(location.hash!==allowedHash)endFactoryCall();};
  const hide=()=>{if(document.hidden)endFactoryCall();};
  window.addEventListener("hashchange",leave);window.addEventListener("pagehide",endFactoryCall);document.addEventListener("visibilitychange",hide);
  window.dispatchEvent(new CustomEvent("ct-voice-busy",{detail:true}));
  update({...idle,active:true,room:setup.room,run:resume?.id,task:resume?.task});
  const sayLine=async(text:string,voice?:PocketVoice)=>{
    signal.throwIfAborted();
    const line=new AbortController();
    const stop=()=>line.abort(signal.reason);
    const skip=()=>line.abort(new DOMException("Audio skipped","AbortError"));
    signal.addEventListener("abort",stop,{once:true});
    skipAudio=skip;
    update({phase:"preparing",status:text,level:undefined});
    try {
      await playback.speak(text,line.signal,voice,()=>update({phase:"speaking"}));
    } catch (error) {
      signal.throwIfAborted();
      if(!line.signal.aborted)throw error;
      playback.close();
      playback=new SpeechOutput(output);
    } finally {
      signal.removeEventListener("abort",stop);
      if(skipAudio===skip)skipAudio=undefined;
    }
  };
  const hear=async(prompt:string,turnSignal=signal)=>{
    for(let attempt=0;attempt<3;attempt++){
      turnSignal.throwIfAborted();
      update({status:prompt,phase:"opening",level:undefined,caption:undefined});
      let finish:(()=>void)|undefined;
      let text:string;
      try {
        text=await listen(service,turnSignal,stop=>{
          finish=()=>{update({phase:"transcribing",level:undefined});stop();};
          finishTurn=finish;
          update({phase:"listening"});
        },()=>update({phase:"transcribing",level:undefined}),
        level=>{if(state.phase==="listening")update({level:Math.min(100,Math.round(level*2500))});},
        caption=>{if(!turnSignal.aborted && caption!==state.caption)update({caption});});
      } finally {
        if(finishTurn===finish)finishTurn=undefined;
      }
      turnSignal.throwIfAborted();
      update({phase:"waiting",level:undefined});
      if(closing.has(callCommand(text))){endFactoryCall();turnSignal.throwIfAborted();}
      if(text){update({transcript:text,caption:undefined});return text;}
      prompt="I didn’t hear any words. Try again when Listening appears.";
    }
    throw new Error(noSpeech);
  };
  async function confirmBrief():Promise<Decision> {
    signal.throwIfAborted();
    const capture=new AbortController();
    const turnSignal=AbortSignal.any([signal,capture.signal]);
    let choose:(decision:Decision)=>void=()=>{};
    let abort:()=>void=()=>{};
    const choice=new Promise<Decision>((resolve,reject)=>{
      choose=decision=>{resolve(decision);capture.abort();};
      abort=()=>reject(signal.reason);
      signal.addEventListener("abort",abort,{once:true});
    });
    confirmationAction=choose;
    update({confirmationReady:true});
    const listenForDecision=async()=>{
      for(let attempt=0;attempt<3;attempt++){
        let text:string;
        try{
          text=await hear("Say “confirm factory run” or “change brief”, or choose below.",turnSignal);
        }catch(error){
          turnSignal.throwIfAborted();
          if(error instanceof Error && error.message===noSpeech)break;
          throw error;
        }
        const command=callCommand(text);
        if(command==="confirm factory run" || command==="confirm the factory run")return "confirm" as const;
        if(command==="change brief" || command==="replace brief")return "change" as const;
      }
      update({phase:"waiting",status:"Choose Confirm factory run or Change brief below.",caption:undefined});
      return choice;
    };
    try{return await Promise.race([choice,listenForDecision()]);}
    finally{
      signal.removeEventListener("abort",abort);
      capture.abort();
      if(confirmationAction===choose){
        confirmationAction=undefined;
        if(!signal.aborted)update({confirmationReady:false});
      }
    }
  }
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
    let id:string;
    let run:FactoryRunSummary;
    if(resume){
      id=resume.id;
      run=await snapshot();
      if(!workerConsultationOpen(run))throw new Error("The worker consultation has closed.");
    }else{
      let brief=existingBrief.trim();
      for(;;){
        if(!brief)brief=await hear("Tell "+setup.lead+" what you’d like to build.");
        update({draft:brief,transcript:brief});
        if(new TextEncoder().encode(brief).length>8000)throw new Error("Shorten the brief to 8,000 UTF-8 bytes.");
        update({confirmation:"After independent review, the run may execute checks, push the branch, and open a draft PR against "+setup.expected_base+"."});
        const readback=brief.length<=120 ? "I heard: "+brief.replace(/[.!?]+$/,"")+". " : "Review your brief on screen. ";
        await sayLine(readback+"This can run checks, push the branch and open a draft PR against "+setup.expected_base+". The confirmation options are on screen.");
        if(await confirmBrief()==="confirm")break;
        brief="";
        update({draft:"",transcript:undefined,confirmation:undefined});
      }
      signal.throwIfAborted();update({status:"Starting your confirmed run…",phase:"waiting",launching:true,confirmation:undefined,transcript:undefined});
      const request={...setup,brief,voice_handoff:true};
      const storageKey="ct-factory-attempt:"+setup.room, payload=JSON.stringify(request);
      let requestId=crypto.randomUUID();
      try{
        const previous=JSON.parse(sessionStorage.getItem(storageKey) || "null");
        if(previous?.payload===payload && typeof previous.id==="string")requestId=previous.id;
        sessionStorage.setItem(storageKey,JSON.stringify({payload,id:requestId}));
      }catch{/* Storage is optional. */}
      const {id:accepted}=await deliver(()=>startFactoryRun({...request,request_id:requestId}));
      if(accepted)try{sessionStorage.removeItem(storageKey);}catch{/* Storage is optional. */}
      if(signal.aborted && accepted && generation===ownGeneration)update({run:accepted,draft:"",launching:false,status:"Call ended. The confirmed factory run was accepted and will appear in project tasks."});
      signal.throwIfAborted();if(!accepted)throw new Error("The factory did not return a run ID.");
      id=accepted;
      update({run:id,draft:"",launching:false,status:"Waiting for "+setup.lead+" to assign the task…"});
      for(;;){
        run=await snapshot();
        if(run.task && (!onReady || await onReady(run.task))){signal.throwIfAborted();break;}
        await sleep(signal);
      }
    }
    const task=run.task!;
    allowedHash=taskRoomLink(setup.room,task);update({task});
    location.hash=allowedHash;
    let last=resume ? Math.max(0,...(await getTaskMessages(setup.room,task,undefined,1)).map(row=>row.id)) : 0;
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
    let greetingRead=false;
    while(!resume){
      run=await snapshot();
      if(run.record?.lead && !greetingRead){
        greetingRead=await play(run.record.lead,setup.lead,"lead");
        if(!greetingRead && run.voice_greeting){await sayLine(setup.lead+". "+run.voice_greeting,pocketVoiceFor(setup.room,run.record.lead,"lead",setup.lead));greetingRead=true;}
      }
      if(workerConsultationOpen(run))break;
      if(["returning","returned","expired"].includes(run.voice_phase || ""))throw new Error("The worker consultation has closed.");
      const implementing=setup.worker+" is implementing the brief. The microphone is off.";
      if(state.status!==implementing)update({phase:"waiting",status:implementing});
      await sleep(signal);
    }
    const worker=run.record!.worker, lead=run.record!.lead;
    if(!resume)await sayLine(setup.worker+" is ready. The handoff options are on screen.");
    const leadCommands=new Set(["return to lead","return to the lead","return to "+callCommand(setup.lead),"switch to "+callCommand(setup.lead),"back to "+callCommand(setup.lead),"go back to "+callCommand(setup.lead)]);
    const workerCommands=new Set(["switch to codex","switch to code x","talk to codex","talk to code x","switch to worker","switch to the worker","switch to "+callCommand(setup.worker),"talk to "+callCommand(setup.worker)]);
    let joined=Boolean(resume);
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
      try{turn=await hear(joined ? "Ask "+setup.worker+" a question, or say “back to "+setup.lead+"”." : "Say “switch to "+setup.worker+"”, or “back to "+setup.lead+"”.");}finally{watching=false;clearInterval(monitor);}
      const cmd=callCommand(turn);
      if(workerCommands.has(cmd)){joined=true;continue;}
      const returning=leadCommands.has(cmd);
      if(!joined && !returning)continue;
      update({draft:turn,status:"Sending to "+(returning?setup.lead:setup.worker)+"…"});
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
      if(returning){update({status:"Back with "+setup.lead+". Review will continue in this task.",phase:"waiting"});break;}

    }
  }catch(error){
    if(!signal.aborted)update({status:(state.launching?"Call ended before the run receipt arrived. Check project tasks. ":"Call ended. ")+String(error).replace(/^Error:\s*/,""),phase:"waiting",level:undefined});
  }finally{
    playback.close();
    window.removeEventListener("hashchange",leave);window.removeEventListener("pagehide",endFactoryCall);document.removeEventListener("visibilitychange",hide);
    if(controller===current){current.abort();controller=undefined;update({active:false,phase:"waiting",level:undefined});}
    if(!controller)window.dispatchEvent(new CustomEvent("ct-voice-busy",{detail:false}));
  }
}
