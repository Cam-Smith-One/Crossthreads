import { useEffect, useState, type ReactNode } from "react";
import { GitBranch, ListFilter, MessageSquare, Search, Users, X } from "lucide-react";
import { getProjectSubagents, getThreads, type RoomView, type ThreadSummary } from "@/api";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { AgentMark } from "./AgentMark";
import { useProjectAgentName } from "@/lib/projectAgents";
import { projectRows, findProjectRows, type ProjectRow } from "@/lib/projectBrowser";
import "./project-threads.css";
import { rememberActiveThread } from "@/lib/projectNavigationPrefs";
import { workspaceLink } from "@/lib/workspace";

/** Open task conversations stay available while moving between briefs and diffs. */
export function ProjectThreads({ projectView, selected, onTeam, onThread, canIndex, children }: {
  projectView: RoomView; selected: string; canIndex: boolean; children?: ReactNode; onTeam: () => void;
  onThread: (target: {id:string; device?:string | null}) => void;
}) {
  const room = projectView.room;
  const tasks = projectView.tasks ?? [];
  const name = useProjectAgentName(room);
  const [wide,setWide] = useState(() => window.matchMedia("(min-width: 1200px)").matches);
  const [expanded,setExpanded] = useState(() => {
    try { return localStorage.getItem("ct-project-browser-rail") !== "closed"; } catch { return true; }
  });
  useEffect(() => {
    const layout = window.matchMedia("(min-width: 1200px)");
    const sync = () => { setWide(layout.matches); setOpen(false); };
    layout.addEventListener("change",sync);
    return () => layout.removeEventListener("change",sync);
  }, []);
  function toggleRail() {
    setExpanded(!expanded);
    try { localStorage.setItem("ct-project-browser-rail",expanded ? "closed" : "open"); } catch { /* Browser storage is optional. */ }
  }
  const [open,setOpen] = useState(false);
  const [expandedGroups,setExpandedGroups] = useState<Partial<Record<ProjectRow["kind"], boolean>>>({});
  const [query,setQuery] = useState("");
  const [threads,setThreads] = useState<ThreadSummary[]>([]);
  const [indexing,setIndexing] = useState(false);
  const [notice,setNotice] = useState("");
  const visible = wide ? expanded : open;
  useEffect(() => {
    if (!visible) return;
    let active = true;
    setQuery("");
    setNotice("Loading indexed threads…");
    getThreads(room).then(result => {
      if (!active) return;
      setThreads(result.threads);
      setNotice(result.unreachable.length ? "Some paired devices are offline." : "");
    }).catch(() => { if (active) setNotice("Could not load indexed threads. Reopen to retry."); });
    return () => { active = false; };
  }, [visible,room]);
  const all = projectRows(projectView,threads,name);
  const matching = findProjectRows(all,query);
  const storageKey = "ct-open-task-tabs:" + room;
  const [tabs, setTabs] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
    } catch { return []; }
  });
  useEffect(() => {
    rememberActiveThread(room, selected);
    if (selected) setTabs(current => current.includes(selected) ? current : [...current, selected]);
  }, [room, selected]);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(tabs)); } catch { /* Optional history. */ }
  }, [storageKey, tabs]);
  const project = "#/rooms/" + encodeURIComponent(room);
  async function indexSessions() {
    setIndexing(true);
    try {
      await getProjectSubagents(room, undefined, true);
      const result = await getThreads(room);
      setThreads(result.threads);
      setNotice(result.unreachable.length ? "Some paired devices are offline." : "");
    } catch {
      setNotice("Could not index project sessions. Try again.");
    } finally {
      setIndexing(false);
    }
  }

  function visit(row: ProjectRow) {
    setOpen(false);
    if (row.kind === "thread") onThread({id:row.id, device:row.device});
    else if (row.kind === "agent") onTeam();
    else window.location.hash = row.kind === "task" ? workspaceLink(room, row.id) : project;
  }

  const list = <>
        <label className="project-browser-search"><Search size={16}/><input type="search" aria-label="Filter project" placeholder="Find a conversation, task or agent…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <div className="project-browser-results">
          {(["chat","thread","task","agent"] as const).map(kind => {
            const rows = matching.filter(row=>row.kind===kind);
            if (!rows.length && query.trim()) return null;
            const shown = query.trim() || expandedGroups[kind] ? rows : rows.slice(0,5);
            return <section key={kind}><h3>{{chat:"Conversation",thread:"Indexed threads",task:"Task workspaces",agent:"Participants"}[kind]} <span>{rows.length}</span></h3>
              {!rows.length && <p>{kind === "task" ? "No tasks yet." : kind === "agent" ? "No participants have joined." : "No indexed threads for this project."}</p>}
              {kind === "thread" && canIndex && !query.trim() && <button className="project-browser-index" disabled={indexing || notice.startsWith("Loading")} onClick={indexSessions}>{indexing ? "Indexing sessions…" : "Index local Claude and Codex sessions"}</button>}
              {shown.map(row=><button key={row.id+"/"+(row.device || "")} className="project-browser-row" aria-current={(row.kind === "chat" && !selected) || (row.kind === "task" && selected === row.id) ? "page" : undefined} onClick={()=>visit(row)}>
                <RowMark row={row}/>
                <span className="project-browser-label"><strong>{row.title}</strong><small>{row.detail}</small></span>
                {row.updated > 0 && <time dateTime={new Date(row.updated).toISOString()} title={new Date(row.updated).toLocaleString()}>{activityLabel(row.updated)}</time>}
              </button>)}
              {rows.length > 5 && !query.trim() && <button className="project-browser-index" aria-expanded={!!expandedGroups[kind]}
                onClick={()=>setExpandedGroups(groups=>({...groups,[kind]:!groups[kind]}))}>{expandedGroups[kind] ? "Show fewer" : "Show all " + rows.length}</button>}
            </section>;
          })}
          {!matching.length && <p>No matches for “{query}”.</p>}
          {notice && <p role="status">{notice}</p>}
        </div>
  </>;
  return <><nav className="project-open-tabs" aria-label="Open conversations">
    <a href={project} aria-current={!selected ? "page" : undefined}><MessageSquare size={14}/>Project chat</a>
    {tabs.map(id => {
      const task = tasks.find(t => t.id === id);
      if (!task) return null;
      return <div key={id} data-active={selected === id}>
        <a href={workspaceLink(room,id)} aria-current={selected === id ? "page" : undefined} title={task.title}><GitBranch size={13}/><span>{task.title}</span></a>
        <button type="button" title={"Close " + task.title} aria-label={"Close tab for " + task.title} onClick={() => {
          if (selected === id) window.location.hash = project;
          setTabs(current => current.filter(tab => tab !== id));
        }}><X size={12}/></button>
      </div>;
    })}
    {wide ? <button className="project-browse-trigger" aria-expanded={expanded} onClick={toggleRail}><ListFilter size={16}/>{expanded ? "Hide project browser" : "Browse project"}</button> :
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><button className="project-browse-trigger"><ListFilter size={16}/>Browse project</button></DialogTrigger>
      <DialogContent className="project-browser">
        <header><DialogTitle>{projectView.label}</DialogTitle>
          <DialogDescription>Project conversations, tasks and participants</DialogDescription></header>
        {list}
      </DialogContent>
    </Dialog>}
  </nav><div className="project-browser-shell">
    {wide && expanded && <aside className="project-browser-rail" aria-label="Browse project">
      <header><span>Project browser</span><strong>{projectView.label}</strong></header>
      {list}
    </aside>}
    {children}
  </div></>;
}

function RowMark({row}: {row:ProjectRow}) {
  if (row.kind === "agent") return <AgentMark agent={row.id}/>;
  if (row.kind === "thread" && row.tools?.length) return <AgentMark agent={row.tools[0]} tech={row.tools[0] === "claude-code" || row.tools[0] === "gemini-cli" || row.tools[0] === "grok-build" ? row.tools[0] : undefined} />;
  if (row.kind === "task") return <GitBranch size={16}/>;
  return row.kind === "chat" ? <MessageSquare size={16}/> : <Users size={16}/>;
}

function activityLabel(ts: number) {
  const day = new Date(ts);
  return day.toDateString() === new Date().toDateString()
    ? day.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"})
    : day.toLocaleDateString(undefined,{month:"short",day:"numeric",...(day.getFullYear() !== new Date().getFullYear() ? {year:"numeric" as const} : {})});
}
