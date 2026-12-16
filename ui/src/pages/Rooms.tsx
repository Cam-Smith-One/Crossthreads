import { useConversationFeed } from "@/lib/useConversationFeed";
import { AgentMark, AgentTools } from "@/components/AgentMark";
import { ProjectCrew } from "@/components/ProjectCrew";
// Project conversations, scoped task workspaces and their live participants.

import * as React from "react";
import { ArrowDown, AudioLines, ChevronDown, FolderGit2, ListTodo, MessagesSquare, PanelRightOpen, Smartphone, Users, X } from "lucide-react";
import { getRooms, type RoomView } from "@/api";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { ProjectMessage, initials, identityTone } from "@/components/ProjectMessage";
import "./project-chat.css";
import { ProjectSubagents } from "@/components/ProjectSubagents";
import { ProjectThreads } from "@/components/ProjectThreads";
import { TaskReview } from "@/components/TaskReview";
import { Button } from "@/components/ui/button";
import { useProjectAgentName } from "@/lib/projectAgents";
import { reviewAttachment, taskRoomLink } from "@/lib/reviewConversation";
import { parseRoomLink } from "@/lib/roomVoice";
import { StoppedFactoryRuns } from "@/components/StoppedFactoryRuns";
import { RoomComposer } from "@/components/RoomComposer";
import { Skeleton } from "@/components/ui/skeleton";
import { CommandLine } from "@/components/common";
import { IncomingCalls } from "@/components/IncomingCalls";
import { GrokBot } from "@/components/GrokBot";
import { CrewBoard } from "@/components/CrewBoard";

/** Refresh slowly while the page is hidden (for the sidebar dot), quickly while shown. */
const IDLE_MS = 15_000;
const OPEN_MS = 2_000;

function clock(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function since(ts: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function dayLabel(ts: number): string {
  const d = new Date(ts * 1000);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400_000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function RoomsPage({
  active,
  onError,
  canPost,
  canManageCrew,
  onOpenSession,
  onOpenThread,
  onRooms,
  onListening,
  onAsks,
}: {
  active: boolean;
  onError: (m: string) => void;
  canPost: boolean;
  canManageCrew: boolean;
  onOpenThread: (target: {id:string; device?:string | null}) => void;
  onOpenSession?: (id: string) => void;
  onRooms?: (rooms: RoomView[]) => void;
  onListening: (b: boolean) => void;
  /** How many requests to start an agent are waiting on this computer. */
  onAsks?: (n: number) => void;
}) {
  const open = active;
  const [rooms, setRooms] = React.useState<RoomView[] | null>(null);
  const [linkedVoice, setLinkedVoice] = React.useState<ReturnType<typeof parseRoomLink>>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [details, setDetails] = React.useState(false);
  const [panel, setPanel] = React.useState<"tasks" | "changes" | "team">("tasks");
  const [wide, setWide] = React.useState(() => window.matchMedia("(min-width: 1080px)").matches);
  React.useEffect(() => {
    const layout = window.matchMedia("(min-width: 1080px)");
    const update = () => setWide(layout.matches);
    layout.addEventListener("change", update);
    return () => layout.removeEventListener("change", update);
  }, []);
  const [atLatest, setAtLatest] = React.useState(true);
  const [readThrough,setReadThrough] = React.useState(0);
  const priorHeight=React.useRef<{key:string;height:number;first:number}|null>(null);
  const [roomsError, setRoomsError] = React.useState(false);
  const stream = React.useRef<HTMLDivElement>(null);
  const stick = React.useRef(true);
  const scopedTask = linkedVoice?.room===selected ? linkedVoice?.task : undefined;
  const roomFeed = useConversationFeed(open && selected ? selected : "");
  const taskFeed = useConversationFeed(open && selected && scopedTask ? selected : "", scopedTask);
  const feed = scopedTask ? taskFeed : roomFeed;
  const timeline=feed.rows, messages=roomFeed.rows, loadingMsgs=feed.loading, messagesError=feed.error;
  function refreshMessages(){roomFeed.refresh();if(scopedTask)taskFeed.refresh();}

  const list = rooms ?? [];
  const label = useProjectAgentName(selected || "");
  const current = list.find((r) => r.room === selected) ?? null;
  const anyoneListening = list.some((r) => r.agents.some((a) => a.listening));
  React.useEffect(() => {
    onListening(anyoneListening);
  }, [anyoneListening, onListening]);
  const asking = list.filter((r) => (r.asks_here ?? []).length > 0);
  const askCount = asking.reduce((n, r) => n + (r.asks_here ?? []).length, 0);
  React.useEffect(() => {
    onAsks?.(askCount);
  }, [askCount, onAsks]);
  // Opening the page with a request waiting shows that room.
  const firstAsking = asking[0]?.room;
  React.useEffect(() => {
    if (open && firstAsking && !window.location.hash.startsWith("#/rooms/")) setSelected(firstAsking);
  }, [open, firstAsking]);

  const refresh = React.useCallback(async () => {
    const l = await getRooms();
    setRoomsError(false);
    setRooms(l);
    onRooms?.(l);
    return l;
  }, [onRooms]);

  React.useEffect(() => {
    if (!open) return;
    function followRoomLink() {
      const link = parseRoomLink(window.location.hash);
      setLinkedVoice(link);
      if (link) {
        setSelected(link.room);
        stick.current = true;
        setAtLatest(true);
        if (!window.matchMedia("(min-width: 1080px)").matches) setDetails(false);
      }
    }
    followRoomLink();
    window.addEventListener("hashchange", followRoomLink);
    window.addEventListener("ct-review-focus", followRoomLink);
    return () => { window.removeEventListener("hashchange", followRoomLink); window.removeEventListener("ct-review-focus", followRoomLink); };
  }, [open]);

  // Keep the room list fresh: slowly when hidden, quickly when shown.
  React.useEffect(() => {
    let cancelled = false;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      refresh()
        .then((l) => {
          if (!cancelled && open) setSelected((s) => s ?? l[0]?.room ?? null);
        })
        .catch(() => { if (!cancelled) setRoomsError(true); });
    };
    tick();
    const timer = window.setInterval(tick, open ? OPEN_MS : IDLE_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, refresh]);

  // Preserve the reading position when earlier pages appear; follow only new arrivals.
  React.useLayoutEffect(() => {
    const el = stream.current;
    if(!el)return;
    const anchor=priorHeight.current;
    if(anchor && anchor.key===feed.key && timeline[0]?.id!==anchor.first){
      el.scrollTop+=el.scrollHeight-anchor.height;
      priorHeight.current=null;
    } else if(stick.current) el.scrollTop=el.scrollHeight;
  }, [timeline, linkedVoice,feed.key]);

  const incoming = canPost && <IncomingCalls key="calls" rooms={rooms} canApprove={canManageCrew} onAnswer={room => {
    setSelected(room);
    setDetails(false);
    window.location.hash = `#/rooms/${encodeURIComponent(room)}`;
  }} />;
  if (!open) return <div>{incoming}</div>;

  const roomLink = linkedVoice?.room === current?.room ? linkedVoice : null;
  const taskId = roomLink?.task || "";
  const task = current?.tasks?.find(t => t.id === taskId);
  const reviewKey = roomLink?.review || "";
  const review = current && task && reviewKey ? reviewAttachment(reviewKey,current.room,taskId) : undefined;
  const unavailable = Boolean((taskId && !task) || (reviewKey && !review));
  const context = task ? { taskId, taskTitle: task.title, branch: review?.branch || task.branch || "", commit: review?.commit || "", review, reviewKey } : undefined;
  const listening = current?.agents.filter((a) => a.listening) ?? [];

  const tasks = current?.tasks ?? [];
  const byRecent = [...tasks].sort((a,b) => b.updated - a.updated);
  const relevant = task || byRecent.find(t=>t.status==="blocked") || byRecent.find(t=>t.status==="doing") || byRecent.find(t=>t.status==="todo") || byRecent.find(t=>t.status==="done");
  const activeAgents = [...(current?.agents || [])].sort((a,b)=>Number(b.listening) - Number(a.listening));
  const pending = canManageCrew ? current?.asks_here?.length ?? 0 : 0;
  const participantName = relevant?.owner ? label(relevant.owner) : "";
  const nextStep = relevant && ({todo:participantName ? "Waiting for " + participantName + " to start" : "Choose someone to take this task", doing:participantName ? participantName + " is working on it" : "Work in progress", blocked:participantName ? participantName + " needs help" : "This task needs help", done:participantName ? participantName + " returned the result" : "Result returned", cancelled:"Choose another task"})[relevant.status];
  const changed = () => refresh().catch(() => setRoomsError(true));

  function inspect(tab: typeof panel) { setPanel(tab); setDetails(true); }
  const evidenceTask = task || relevant;
  const inspector = current && <>
    <nav className="project-inspector-tabs" aria-label="Inspector view">
      {(["tasks", ...(canManageCrew && evidenceTask ? ["changes" as const] : []), "team"] as const).map(tab =>
        <button key={tab} aria-pressed={panel === tab} onClick={()=>setPanel(tab)}>{tab === "tasks" ? "Tasks" : tab === "changes" ? "Changes" : "Team"}</button>)}
    </nav>
    {panel === "changes" && evidenceTask && canManageCrew ?
      <div className="project-inspector-body"><h2>{evidenceTask.title}</h2><TaskReview key={evidenceTask.id} room={current.room}
        task={evidenceTask} agents={activeAgents.map(a=>a.name)} onChanged={changed} onDiscuss={()=>setDetails(false)}/></div> :
      panel === "team" ? <div className="project-inspector-body">          <div><h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Users size={15}/>Participants</h3>
            <ul className="space-y-1.5">{activeAgents.map(a=><li className="flex items-center gap-2 text-sm" key={a.name}>
              <span className="project-avatar" data-tone={identityTone(a.name)}>{initials(label(a.name))}</span><strong><AgentMark agent={a.name}/> {label(a.name)}</strong><span className="text-xs text-muted-foreground">{a.listening ? "Listening" : "Last seen "+since(a.seen)}</span>
            </li>)}</ul></div>
          {canManageCrew && <div><GrokBot room={current.room} tasks={tasks} selectedTask={taskId} onChanged={changed}/></div>}
          {canManageCrew && onOpenSession && <ProjectSubagents key={current.room} room={current.room} onOpen={onOpenSession}/>}
        <details className="rounded-md border p-3 text-sm"><summary>Project metadata</summary><div className="mt-2 space-y-2 break-words text-xs text-muted-foreground">
            <code>{current.room}</code><p>{current.turns}{current.max_turns ? " / "+current.max_turns : ""} conversation turns{current.closed && " · Exchange closed"}</p>
            {current.claims.map(c=><p key={c.path}>{c.path} · {label(c.holder)} until {clock(c.expires)}</p>)}
          </div></details>
</div> :
      <div className="project-inspector-body">          <CrewBoard key={current.room} room={current.room} tasks={tasks} asksHere={canManageCrew ? current.asks_here : []}
            agents={activeAgents.map(a=>a.name)}  canInspect={canManageCrew} canEdit={canManageCrew} onChanged={changed} onError={onError}/>
</div>}
  </>;

  return <AgentTools.Provider value={current?.agent_tools ?? {}}><section className="project-thread" aria-label="Projects">
    <header className="project-thread-bar">
      <div className="project-location"><FolderGit2 size={16}/><span>Projects</span>
        {list.length > 0 && <><span aria-hidden="true">/</span><label className="project-switch">
          <select aria-label="Switch project" value={selected || ""} onChange={e=>{setSelected(e.target.value); window.location.hash="/rooms/"+encodeURIComponent(e.target.value);}}>
            {selected && !current && <option value={selected}>Unavailable project</option>}
            {list.map(r=><option key={r.room} value={r.room}>{r.label}</option>)}
          </select><ChevronDown size={12}/></label></>}
      </div>
      <div className="project-utilities">
        {canManageCrew && current && <ProjectCrew key={current.room} room={current.room}/>}
        {canPost && <details className="project-call-settings"><summary aria-label="Call settings"><AudioLines size={15}/><span>Calls</span></summary><div>{incoming}</div></details>}
        {current && <Button size="sm" variant="ghost" aria-expanded={details} onClick={()=>setDetails(!details)}><PanelRightOpen/>Inspector</Button>}
      </div>
    </header>
    {roomsError && <p role="status" className="project-alert">Project updates paused. Reconnecting…</p>}
    {rooms === null ? <div className="space-y-3 p-5"><Skeleton className="h-7 w-1/3"/><Skeleton className="h-20"/></div> :
      !current ? <div className="project-chat-empty"><MessagesSquare size={28}/><h1>{selected ? "Waiting for this project" : "Your project conversations"}</h1>
        <p>{selected ? "Choose an available project above or wait for an agent to join." : "Connect a folder and choose your first agent to start a conversation."}</p>
        {canManageCrew ? <ProjectCrew key={selected || "new"} room={selected || undefined}/> : <Button asChild variant="outline"><a href="#/threads">Go to Agent desk</a></Button>}
        <details><summary>Using an existing agent terminal?</summary><p>Open the project and ask your agent to run <code>/crossthreads listen</code>. To wake the agent when work arrives, install its hooks.</p><CommandLine cmd="crossthreads hooks install"/></details>
      </div> : <>
        <ProjectThreads key={current.room} canIndex={canManageCrew} projectView={current} selected={taskId} onTeam={()=>inspect("team")} onThread={onOpenThread}>
        <div className="project-workbench"><div className="project-chat-column">
        <header className="project-thread-heading">
          <div className="project-title"><h1>{task ? task.title : current.label}</h1>
            {taskId && <a href={"#/rooms/"+encodeURIComponent(current.room)}>Full conversation</a>}</div>
          <button className="project-participants" onClick={()=>inspect("team")} aria-label="View project participants">
            {activeAgents.slice(0,3).map(a=><span key={a.name} className="project-agent-chip"><AgentMark agent={a.name}/>{label(a.name)}</span>)}
            {activeAgents.length>3 && <span>+{activeAgents.length-3}</span>}
            {!activeAgents.length && <span>No agents have joined</span>}
            {listening.length > 0 && <span className="project-live">{listening.length} listening</span>}
          </button>
        </header>
        {(relevant || pending > 0) && <div className="project-now">
          <ListTodo size={17}/><div><span>{pending ? "Approval needed" : relevant?.status === "done" ? "Latest result" : "Current task"}</span><strong>{pending ? "An agent is waiting for permission to start" : task ? nextStep : relevant?.title}</strong>
          {nextStep && !pending && !task && <small>{nextStep}</small>}</div>
          {pending || taskId ? <Button size="sm" variant="outline" onClick={()=>inspect(pending ? "tasks" : "changes")}>{pending ? "Review request" : "Task details"}</Button> :
            relevant && <a href={taskRoomLink(current.room,relevant.id)}>Open task</a>}
        </div>}
                {canManageCrew && <StoppedFactoryRuns key={current.room} room={current.room} task={taskId} onResumed={()=>refreshMessages()}/>}
        <section aria-label="Project conversation" className="project-chat-body">
        <div ref={stream} style={{overflowAnchor:"none"}} className="project-stream scrollbar-thin" role="log" aria-live="polite" aria-label="Conversation timeline" onScroll={e=>{
          const el=e.currentTarget;
          const following=el.scrollHeight-el.scrollTop-el.clientHeight<60;
          if(stick.current && !following)setReadThrough(timeline[timeline.length-1]?.id || 0);
          stick.current=following;setAtLatest(following);
        }}>
          {feed.earlier && <button className="project-load-history" disabled={feed.loadingEarlier} onClick={()=>{stick.current=false;
            if(stream.current && timeline.length)priorHeight.current={key:feed.key,height:stream.current.scrollHeight,first:timeline[0].id};
            feed.loadEarlier();}}>{feed.loadingEarlier?"Loading earlier messages…":"Load earlier messages"}</button>}
          {loadingMsgs && timeline.length===0 && <Skeleton className="h-12 w-2/3"/>}
          {messagesError && <p role="status" className="project-alert">Reconnecting to the conversation…</p>}
          {!loadingMsgs && !messagesError && !timeline.length && <div className="project-chat-empty"><MessagesSquare size={24}/><h2>{task ? "Start the task conversation" : "Start the conversation"}</h2><p>{task ? "Assignments, replies, and reviews for this task appear here." : listening.length ? "Your crew is listening. Send the first message below." : "Send a brief or open an agent in this project."}</p></div>}
          {timeline.map((m,i)=>{
            const prev=timeline[i-1];
            const newDay=!prev || new Date(prev.ts*1000).toDateString()!==new Date(m.ts*1000).toDateString();
            const grouped=Boolean(!newDay && prev?.author===m.author && prev.device===m.device && prev.to===m.to && prev.human===m.human && m.ts-prev.ts<120);
            return <React.Fragment key={m.id}>{newDay && <div className="project-day"><span>{dayLabel(m.ts)}</span></div>}
              <ProjectMessage message={m} grouped={grouped} label={label} tasks={tasks}/></React.Fragment>;
          })}
        </div>
        {!atLatest && <Button size="sm" variant="outline" className="project-jump" onClick={()=>{stick.current=true;stream.current?.scrollTo({top:stream.current.scrollHeight});}}><ArrowDown/>{timeline.some(m=>m.id>readThrough) ? timeline.filter(m=>m.id>readThrough).length+" new · Jump to latest" : "Jump to latest"}</Button>}
        </section>
                {unavailable ? <div role="status" className="space-y-2 border-t p-3 text-sm">
                  <p>{!task ? "This task is unavailable in this project." : "This review attachment is unavailable in this tab. Reopen it from the task inspector."}</p>
                  <a className="text-primary underline" href={task ? taskRoomLink(current.room,taskId) : "#/rooms/" + encodeURIComponent(current.room)}>{task ? "Open task conversation" : "Open project conversation"}</a>
                </div> : canPost ? (
                  <RoomComposer canUseModels={canManageCrew} key={JSON.stringify([current.room,taskId,reviewKey])} context={context} defaultRecipient={task?.owner || task?.created_by}
                    requestedVoice={review?.reviewer || roomLink?.voice || ""} room={current} messages={messages} loading={roomFeed.loading}
                    onSent={() => { stick.current = true; refreshMessages(); }} onError={onError} />
                ) : (
                  <p className="flex items-center gap-2 border-t bg-muted/30 px-4 py-3 text-[13px] text-muted-foreground">
                    <Smartphone className="size-4 shrink-0" />
                    Read-only on this phone. To step in from here, allow it in Devices → Phones on your computer.
                  </p>
                )}
          </div>
          {details && wide && <aside className="project-side-inspector" aria-label="Project inspector">
            <button className="inspector-close" onClick={()=>setDetails(false)} aria-label="Close inspector"><X size={16}/></button>{inspector}
          </aside>}
        </div></ProjectThreads>
        <Sheet open={details && !wide} onOpenChange={setDetails}><SheetContent className="gap-4 overflow-y-auto p-5 sm:max-w-lg">
          <SheetTitle>Project inspector</SheetTitle><SheetDescription>{current.label}</SheetDescription>{details && !wide && inspector}
        </SheetContent></Sheet>
      </>}
  </section></AgentTools.Provider>;
}
