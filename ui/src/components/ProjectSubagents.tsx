import { useEffect, useRef, useState } from "react";
import { GitBranch } from "lucide-react";
import { getProjectSubagents, type ProjectSubagent } from "@/api";
import { AgentMark } from "./AgentMark";
import { Button } from "./ui/button";

export function ProjectSubagents({room, onOpen}: {room: string; onOpen: (id: string) => void}) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const nextScan = useRef(false);
  const [agents, setAgents] = useState<ProjectSubagent[]>([]);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const index = nextScan.current;
    nextScan.current = false;
    setStatus(index ? "Indexing this project’s native sessions…" : "Reading indexed sessions…");
    getProjectSubagents(room, controller.signal, index).then(({agents}) => {
      if (controller.signal.aborted) return;
      setAgents(agents);
      setStatus(agents.length ? "" : "No indexed Codex or Claude Code sessions record a subagent in this project.");
    }).catch(() => {
      if (!controller.signal.aborted) setStatus("Could not load indexed subagents. Refresh to retry.");
    });
    return () => controller.abort();
  }, [open, room, refresh]);
  const families = new Map<string, ProjectSubagent[]>();
  const term = query.trim().toLowerCase();
  for (const agent of agents) {
    if (term && ![agent.title, agent.parent_title, agent.parent, agent.tool].some(text => text?.toLowerCase().includes(term))) continue;
    const key = agent.tool + "/" + (agent.parent_id || agent.parent);
    const family = families.get(key);
    if (family) family.push(agent);
    else families.set(key, [agent]);
  }
  return <details className="rounded-md border p-3 text-sm" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Subagent sessions</summary>
    {open && <div className="mt-2 space-y-3">
      <div className="flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">Parent and child transcripts</span>
        <Button size="sm" variant="outline" disabled={status.startsWith("Indexing")} onClick={()=>{ nextScan.current = true; setRefresh(n=>n+1); }}>Index project sessions</Button></div>
      {status && <p role="status" className="text-xs text-muted-foreground">{status}</p>}
      {(agents.length > 8 || query) && <input type="search" aria-label="Find subagent sessions" placeholder="Find a session…" value={query} onChange={e=>setQuery(e.target.value)} className="w-full rounded-md border bg-background px-2 py-1"/>}
      {term && !families.size && <p className="text-xs text-muted-foreground">No matching sessions.</p>}
      {[...families].map(([key, family]) => {
        const parent = family[0];
        return <div key={key} className="min-w-0">
          <p className="flex items-center gap-1 text-xs text-muted-foreground"><AgentMark tech={parent.tool === "codex" ? "codex" : "claude-code"}/>{parent.tool === "codex" ? "Codex" : "Claude Code"} · Parent session</p>
          {parent.parent_id ? <button className="text-left font-medium underline break-all" onClick={()=>onOpen(parent.parent_id!)}>{parent.parent_title || parent.parent}</button> :
            <p className="break-all">{parent.parent} · Transcript unavailable</p>}
          <ul className="mt-1 space-y-1 border-l pl-3">{family.map(child=><li key={child.id}>
            <button className="inline-flex items-start gap-1 text-left text-primary" onClick={()=>onOpen(child.id)}><GitBranch size={14} className="mt-1 shrink-0"/><span className="break-words line-clamp-2" title={child.title}>{child.title || "Open subagent transcript"}</span></button>
          </li>)}</ul>
        </div>;
      })}
    </div>}
  </details>;
}
