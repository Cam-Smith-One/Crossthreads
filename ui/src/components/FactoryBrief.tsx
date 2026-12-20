import { AgentMark } from "@/components/AgentMark";
import { useEffect, useId, useRef, useState } from "react";
import { FolderOpen, GitPullRequest } from "lucide-react";
import { chooseProjectFolder, factoryCheckouts, startFactoryRun, type FactoryCheckout, type FactoryBrief, type RoomView } from "@/api";
import { useProjectAgentName } from "@/lib/projectAgents";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Picker } from "./Picker";

const roles = [
  {key:"lead", title:"Claude lead", initial:"Claude"},
  {key:"worker", title:"Codex worker", initial:"Codex"},
  {key:"reviewer", title:"Claude reviewer", initial:"Béa"},
] as const;
type Setup = Pick<FactoryBrief,"project"|"lead"|"worker"|"reviewer">;
type Attempt = {payload:string; id:string};
const validName = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,23}$/u;
function restore(room:string): Setup {
  const result = {project:"", lead:"Claude", worker:"Codex", reviewer:"Béa"};
  try {
    const saved = JSON.parse(sessionStorage.getItem("ct-factory-setup:"+room) || "{}");
    for (const field of Object.keys(result) as (keyof Setup)[]) if (typeof saved?.[field]==="string") result[field]=saved[field];
  } catch { /* Optional. */ }
  return result;
}
export function useFactoryRun(room:string, enabled:boolean) {
  const [setup,setSetup] = useState(()=>restore(room));
  const [voiceHandoff,setVoiceHandoff]=useState(false);
  const [allowed,setAllowed] = useState(false);
  const [checkouts,setCheckouts]=useState<FactoryCheckout[]>([]);
  const [finding,setFinding]=useState(false);
  const [discoveryError,setDiscoveryError]=useState("");
  const [refreshIndex,setRefreshIndex]=useState(0);
  const selected=checkouts.find(c=>c.path===setup.project);
  useEffect(()=>{
    if(!enabled) return;
    let active=true;
    setAllowed(false);setFinding(true);setCheckouts([]);setDiscoveryError("");
    const timer=window.setTimeout(async()=>{
      try {
        const result=await factoryCheckouts(room,setup.project);
        if(!active)return;
        const choices=result.checkouts || [];
        setCheckouts(choices);
        if(choices.length===1 && choices[0].path!==setup.project)setSetup(previous=>({...previous,project:choices[0].path}));
      } catch(e){if(active)setDiscoveryError(String(e).replace(/^Error:\s*/,""));}
      finally {if(active)setFinding(false);}
    },180);
    return ()=>{active=false;window.clearTimeout(timer);};
  },[enabled,room,setup.project,refreshIndex]);
  const request = useRef<Attempt | null>(null);
  const names = roles.map(r=>setup[r.key].trim().normalize("NFKC"));
  const issue = names.some(n=>!validName.test(n)) ? "Start each name with a letter or digit and use up to 24 letters, digits, hyphens or underscores." :
    new Set(names.map(n=>n.toLowerCase())).size !== names.length ? "Give each role a distinct name." : "";
  function change(key:keyof Setup,value:string) {
    setAllowed(false);const next={...setup,[key]:value};setSetup(next);
    try { sessionStorage.setItem("ct-factory-setup:"+room,JSON.stringify(next)); } catch { /* Optional. */ }
  }
  async function submit(brief:string) {
    if (!allowed || finding || !selected || issue || !brief.trim() || new TextEncoder().encode(brief.trim()).length>8000) throw new Error(issue || "Review the brief and authorize checks and a draft pull request.");
    const fields={room,voice_handoff:voiceHandoff,project:selected.path,expected_base:selected.base,expected_head:selected.head,brief:brief.trim(),lead:names[0],worker:names[1],reviewer:names[2]};
    const key="ct-factory-attempt:"+room;
    const payload=JSON.stringify(fields);
    if (!request.current) try { request.current=JSON.parse(sessionStorage.getItem(key) || "null"); } catch { /* Optional. */ }
    if (request.current?.payload !== payload) request.current={payload,id:crypto.randomUUID()};
    try { sessionStorage.setItem(key,JSON.stringify(request.current)); } catch { /* In-memory retry. */ }
    const {id} = await startFactoryRun({...fields,request_id:request.current.id});
    if (!id) throw new Error("Missing run receipt. Retry to check the same request.");
    request.current=null;
    try { sessionStorage.removeItem(key); } catch { /* Optional. */ }
    setAllowed(false);
    return id;
  }
  return {setup,change,allowed,setAllowed,voiceHandoff,setVoiceHandoff,issue,submit,selected,checkouts,finding,discoveryError,refresh:()=>setRefreshIndex(i=>i+1)};
}
export function FactoryFields({room,run,busy}:{room:RoomView;run:ReturnType<typeof useFactoryRun>;busy:boolean}) {
  const list=useId(), label=useProjectAgentName(room.room);
  const [choosing,setChoosing]=useState(false),[error,setError]=useState("");
  const [editing,setEditing]=useState(false);
  const {setup,change}=run;
  async function choose() {
    setChoosing(true);setError("");
    try {const folder=await chooseProjectFolder();if(folder)change("project",folder);}
    catch(e){setError(String(e).replace(/^Error:\s*/,""));}
    finally{setChoosing(false);}
  }
  return <div className="room-factory-context" aria-label="Factory run settings">
    <div className="room-factory-roles"><GitPullRequest size={14} aria-hidden="true"/>
      {roles.map((role,i)=><span key={role.key}>{i>0 && <span aria-hidden="true">→ </span>}<button type="button" aria-label={"Edit "+role.title} aria-expanded={editing} onClick={()=>setEditing(!editing)}><AgentMark tech={role.key==="worker"?"codex":"claude-code"}/> {setup[role.key] || role.initial}<small>{role.key}</small></button></span>)}
      <button type="button" className="room-factory-config" aria-expanded={editing} onClick={()=>setEditing(!editing)}>{editing ? "Done" : "Configure"}</button>
    </div>
    <div className="room-factory-base">
      <span className="text-xs text-muted-foreground">PR destination</span>
      <Picker label="Checkout and pull request base" disabled={busy || run.finding} value={run.selected?.path || ""} onChange={v=>change("project",v)}
        options={run.checkouts.map(c=>({value:c.path,label:c.base,detail:c.path,icon:<GitPullRequest size={14}/>}))}>
        <GitPullRequest size={14} aria-hidden/><span className="truncate">{run.selected ? run.selected.base+" · "+run.selected.path : run.finding?"Finding eligible checkouts…":run.checkouts.length?"Choose a checkout":"No eligible checkout"}</span>
      </Picker><button type="button" disabled={run.finding||busy} onClick={run.refresh}>Refresh</button>
    </div>
    {run.discoveryError && <p role="alert">{run.discoveryError}</p>}
    {!run.finding && !run.selected && <p className="text-xs text-muted-foreground">{run.checkouts.length ? "Choose the branch to target." : "Use Configure to check another local checkout with a published base branch."}</p>}
    {editing && <fieldset disabled={busy || choosing} className="room-factory-settings">
      {roles.map(r=><label key={r.key}>{r.title}<Input list={list} maxLength={48} value={setup[r.key]} onChange={e=>change(r.key,e.target.value)}/></label>)}
      <datalist id={list}>{[...new Set(room.agents.map(a=>label(a.name)).filter(n=>validName.test(n)))].map(n=><option key={n} value={n}/>)}</datalist>
      <div><label>Local checkout<Input value={setup.project} placeholder="Use this project’s linked folder" onChange={e=>change("project",e.target.value)}/></label>
        {/Mac/i.test(navigator.platform) && <Button type="button" size="sm" variant="outline" onClick={choose}><FolderOpen/>Browse…</Button>}</div>
      <p>New Claude and Codex sessions use these names. A second Claude session reviews the exact commit.</p>
    </fieldset>}
    {run.issue && <p role="alert">{run.issue}</p>}{error && <p role="alert">{error}</p>}
    <label className="room-factory-consent"><input type="checkbox" disabled={busy} checked={run.voiceHandoff} onChange={e=>{run.setVoiceHandoff(e.target.checked);run.setAllowed(false);}}/>
      <span><strong>Talk with {setup.worker || "Codex"} before review</strong><small>When the implementation is ready, ask the worker questions by text or dictation, then return to {setup.lead || "Claude"}.</small></span></label>
    <label className="room-factory-consent"><input type="checkbox" disabled={busy || run.finding || !run.selected} checked={run.allowed} onChange={e=>run.setAllowed(e.target.checked)}/>
      <span><strong>Allow project checks and a draft pull request</strong><small>After approval, run checks, push the reviewed branch and open its draft PR.</small></span></label>
  </div>;
}
