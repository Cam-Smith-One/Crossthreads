import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, MessagesSquare, MessageSquare, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { getProjectSubagents, getThreads, type RoomView, type ThreadSummary } from "@/api";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./ui/dialog";
import { AgentMark } from "./AgentMark";
import { useProjectAgentName } from "@/lib/projectAgents";
import { projectRows, findProjectRows, type ProjectRow } from "@/lib/projectBrowser";
import "./project-threads.css";
import { rememberActiveThread } from "@/lib/projectNavigationPrefs";
import { workspaceLink } from "@/lib/workspace";

/** Room chat and task discussions share one project switcher. */
export function ProjectThreads({ projectView, selected, onThread, canIndex, children }: {
  projectView: RoomView; selected: string; canIndex: boolean; children?: ReactNode;
  onThread: (target: {id:string; device?:string | null}) => void;
}) {
  const room = projectView.room;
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
  const [showSessions,setShowSessions] = useState(false);
  const [query,setQuery] = useState("");
  const [threads,setThreads] = useState<ThreadSummary[]>([]);
  const [indexing,setIndexing] = useState(false);
  const [notice,setNotice] = useState("");
  const visible = wide ? expanded : open;
  const searchActive = !!query.trim();
  const needSessions = visible && (showSessions || searchActive);
  useEffect(() => {
    if (!needSessions) return;
    let active = true;
    setNotice("Loading recorded sessions…");
    getThreads(room).then(result => {
      if (!active) return;
      setThreads(result.threads);
      setNotice(result.unreachable.length ? "Some paired devices are offline." : "");
    }).catch(() => { if (active) setNotice("Could not load sessions. Reopen Recorded sessions to retry."); });
    return () => { active = false; };
  }, [needSessions,room]);
  const all = projectRows(projectView,threads,name);
  const matching = findProjectRows(all,query);
  useEffect(() => { rememberActiveThread(room, selected); }, [room, selected]);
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
    else window.location.hash = row.kind === "task" ? workspaceLink(room, row.id) : project;
  }

  const chats = matching.filter(row => row.kind === "chat");
  const tasks = matching.filter(row => row.kind === "task");
  const sessions = matching.filter(row => row.kind === "thread");

  function conversation(row: ProjectRow) {
    const active = (row.kind === "chat" && !selected) || (row.kind === "task" && selected === row.id);
    return <button key={row.id + "/" + (row.device || "")} className="project-browser-row"
      aria-current={active ? "page" : undefined} onClick={() => visit(row)}>
      {row.kind === "thread" ? <AgentMark agent={row.tools?.[0]} tech={provider(row.tools?.[0])}/> :
        row.kind === "chat" ? <MessagesSquare size={16}/> : <MessageSquare size={15}/>}
      <span className="project-browser-label"><strong>{row.title}</strong><small>{row.detail}</small></span>
      {row.updated > 0 && <time dateTime={new Date(row.updated).toISOString()} title={new Date(row.updated).toLocaleString()}>{activityLabel(row.updated)}</time>}
    </button>;
  }

  const list = <>
    <label className="project-browser-search"><Search size={15}/><input type="search" aria-label="Find conversations"
      placeholder="Find a conversation…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <nav aria-label="Project conversation list" className="project-browser-results">
      {chats.map(conversation)}
      {tasks.length > 0 && <section><h3>Task discussions</h3>{tasks.map(conversation)}</section>}
      {searchActive && !chats.length && !tasks.length && !sessions.length && !notice && <p>No matching conversations.</p>}
      {(!searchActive || sessions.length > 0 || notice) && <section className="project-recorded">
        {searchActive ? <h3>Recorded sessions</h3> :
          <button className="project-browser-disclosure" aria-expanded={showSessions} onClick={()=>setShowSessions(!showSessions)}>
            Recorded sessions <ChevronDown size={15}/></button>}
        {(showSessions || searchActive) && <>
          {sessions.map(conversation)}
          {!sessions.length && !notice && !searchActive && <p>No sessions recorded for this project.</p>}
          {notice && <p role="status">{notice}</p>}
          {canIndex && !searchActive && <button className="project-browser-index" disabled={indexing || notice.startsWith("Loading")} onClick={indexSessions}>
            {indexing ? "Importing sessions…" : "Import local Claude and Codex sessions"}</button>}
        </>}
      </section>}
    </nav>
  </>;
  return <>
    {!wide && <Dialog open={open} onOpenChange={next=>{setOpen(next); if (next) setQuery("");}}>
      <DialogTrigger asChild><button className="project-mobile-switch"><MessagesSquare size={16}/> Conversations <ChevronDown size={14}/></button></DialogTrigger>
      <DialogContent className="project-browser"><header><DialogTitle>Conversations</DialogTitle>
        <DialogDescription>{projectView.label}</DialogDescription></header>{list}</DialogContent>
    </Dialog>}
    <div className="project-browser-shell">
      {wide && (expanded ? <aside className="project-browser-rail" aria-label="Project conversations">
        <header><strong>Conversations</strong><button onClick={toggleRail} aria-label="Hide conversations" title="Hide conversations"><PanelLeftClose size={16}/></button></header>
        {list}
      </aside> : <button className="project-rail-trigger" aria-label="Show conversations" title="Show conversations" onClick={toggleRail}><PanelLeftOpen size={18}/></button>)}
      {children}
    </div>
  </>;
}

function provider(tool?: string) {
  if (tool === "codex" || tool === "claude-code" || tool === "gemini-cli" || tool === "grok-build") return tool;
}

function activityLabel(ts: number) {
  const day = new Date(ts);
  return day.toDateString() === new Date().toDateString()
    ? day.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"})
    : day.toLocaleDateString(undefined,{month:"short",day:"numeric",...(day.getFullYear() !== new Date().getFullYear() ? {year:"numeric" as const} : {})});
}
