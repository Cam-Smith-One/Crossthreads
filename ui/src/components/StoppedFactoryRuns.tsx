import { useEffect, useRef, useState } from "react";
import { RunRecord } from "./RunRecord";
import { RotateCcw } from "lucide-react";
import { factoryRuns, resumeFactoryRun, type FactoryRunSummary } from "@/api";
import { taskRoomLink } from "@/lib/reviewConversation";
import { Button } from "@/components/ui/button";

// A project or task switch can remount this control while the daemon is resuming the same run.
const pending = new Map<string,Promise<{id:string}>>();

export function StoppedFactoryRuns({room,task,onTaskRun,onResumed}:{room:string;task?:string;onTaskRun:(run?:FactoryRunSummary)=>void;onResumed:()=>void}) {
  const [runs,setRuns]=useState<FactoryRunSummary[]>([]);
  const [chosen,setChosen]=useState("");
  const [busy,setBusy]=useState("");
  const [error,setError]=useState("");
  const version=useRef(0);
  const mounted=useRef(false);
  const lock=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    let checking=false;
    const check=async()=>{
      if(checking || lock.current || document.visibilityState!=="visible")return;
      const started=version.current;
      checking=true;
      try {
        const result=await factoryRuns(room,task || undefined);
        if(mounted.current && version.current===started){
          setRuns(result.runs || []);
          onTaskRun(task ? result.runs?.find(r=>r.task===task) : undefined);
        }
      } catch { if(mounted.current && version.current===started)onTaskRun(undefined); }
      finally {checking=false;}
    };
    void check();
    const timer=window.setInterval(check,task ? 3000 : 8000);
    document.addEventListener("visibilitychange",check);
    return ()=>{mounted.current=false;version.current++;window.clearInterval(timer);document.removeEventListener("visibilitychange",check);};
  },[room,task,onTaskRun]);
  const stopped=runs.filter(r=>r.status==="stopped" && (!task || r.task===task));
  const run=stopped.find(r=>r.id===chosen) || stopped[0];
  const current=task ? runs.find(r=>r.task===task) : undefined;
  const record=current?.record ? <RunRecord key={current.id} room={room} run={current} record={current.record}/> : null;
  if(!run)return record;
  async function resume() {
    if(!run || lock.current)return;
    lock.current=true;version.current++;setBusy(run.id);setError("");
    const key=JSON.stringify([room,run.id]);
    let attempt=pending.get(key);
    if(!attempt){
      attempt=resumeFactoryRun(room,run.id).finally(()=>pending.delete(key));
      pending.set(key,attempt);
    }
    try {
      const receipt=await attempt;
      if(receipt.id!==run.id)throw new Error("The coordinator returned a different run receipt.");
      if(mounted.current){setRuns(old=>old.filter(r=>r.id!==run.id));onResumed();}
    } catch(e) {
      if(mounted.current)setError(String(e).replace(/^Error:\s*/,""));
    } finally {
      lock.current=false;if(mounted.current)setBusy("");
    }
  }
  return <>{record}<section aria-label="Stopped factory runs" className="mx-2 mt-1 shrink-0 rounded-lg border bg-card px-3 py-1.5">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <RotateCcw size={13} className="shrink-0 text-muted-foreground"/>
      <div className="min-w-24 flex-1"><strong>{stopped.length===1?"Stopped factory run":stopped.length+" stopped factory runs"}</strong>
        {stopped.length>1 ? <select aria-label="Stopped factory run" className="block w-full truncate bg-transparent text-muted-foreground" value={run.id} disabled={!!busy} onChange={e=>{setChosen(e.target.value);setError("");}}>
          {stopped.map(r=><option key={r.id} value={r.id}>{r.brief || r.id}</option>)}
        </select> : <p className="truncate text-muted-foreground" title={run.brief}>{run.brief || run.id}</p>}
      </div>
      {run.task && <a className="underline underline-offset-2" href={taskRoomLink(room,run.task)}>Open task</a>}
      <Button type="button" size="sm" variant="outline" onClick={resume} disabled={!!busy}>{busy?"Resuming…":"Resume run"}</Button>
    </div>
    {error && <p role="alert" className="mt-1 text-xs text-destructive">{error}</p>}
  </section></>;
}
