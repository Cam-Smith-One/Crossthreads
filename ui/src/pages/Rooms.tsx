// Rooms: where your agents talk to each other, and where you step in. A list
// of rooms beside the conversation (stacked on a phone).

import * as React from "react";
import { ArrowLeft, Ear, Lock, MessagesSquare, Smartphone } from "lucide-react";
import { getRoomMessages, getRooms, type RoomMessage, type RoomView } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { friendlyAgentText, projectAgentName, useProjectAgentName } from "@/lib/projectAgents";
import { referencesTask, reviewAttachment, taskRoomLink } from "@/lib/reviewConversation";
import { parseRoomLink } from "@/lib/roomVoice";
import { RoomComposer } from "@/components/RoomComposer";
import { Skeleton } from "@/components/ui/skeleton";
import { CommandLine, Dot, PageHeader } from "@/components/common";
import { IncomingCalls } from "@/components/IncomingCalls";
import { GrokBot } from "@/components/GrokBot";
import { CrewBoard } from "@/components/CrewBoard";
import { cn } from "@/lib/utils";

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

// A steady colour per agent name, so each voice is easy to follow.
const AUTHOR_TONES = [
  "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  "bg-teal-500/15 text-teal-700 dark:text-teal-300",
];
function authorTone(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return AUTHOR_TONES[h % AUTHOR_TONES.length];
}

function initials(name: string): string {
  const parts = name.split(/[\s\-_.@]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

export function RoomsPage({
  active,
  onError,
  canPost,
  canManageCrew,
  onRooms,
  onListening,
  onAsks,
}: {
  active: boolean;
  onError: (m: string) => void;
  canPost: boolean;
  canManageCrew: boolean;
  onRooms?: (rooms: RoomView[]) => void;
  onListening: (b: boolean) => void;
  /** How many requests to start an agent are waiting on this computer. */
  onAsks?: (n: number) => void;
}) {
  const open = active;
  const [rooms, setRooms] = React.useState<RoomView[] | null>(null);
  const [linkedVoice, setLinkedVoice] = React.useState<ReturnType<typeof parseRoomLink>>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  // On a phone, whether the conversation (rather than the list) is showing.
  const [showConvo, setShowConvo] = React.useState(false);
  const [roomsError, setRoomsError] = React.useState(false);
  const [messagesError, setMessagesError] = React.useState(false);
  const [messages, setMessages] = React.useState<RoomMessage[]>([]);
  const [loadingMsgs, setLoadingMsgs] = React.useState(false);
  const stream = React.useRef<HTMLDivElement>(null);
  const stick = React.useRef(true);
  // The newest message id held for the selected room, read by the poller.
  const last = React.useRef(0);
  const refreshMessages = React.useRef<() => void>();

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
        setShowConvo(true);
      }
    }
    followRoomLink();
    window.addEventListener("hashchange", followRoomLink);
    return () => window.removeEventListener("hashchange", followRoomLink);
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

  // Load the selected room, then keep appending what arrives.
  React.useEffect(() => {
    if (!open || !selected) return;
    let cancelled = false;
    last.current = 0;
    stick.current = true;
    setMessages([]);
    setMessagesError(false);
    setLoadingMsgs(true);
    let pulling = false;
    const pull = () => {
      if (pulling) return;
      pulling = true;
      return getRoomMessages(selected, last.current)
        .then((fresh) => {
          if (cancelled) return;
          setLoadingMsgs(false);
          setMessagesError(false);
          if (fresh.length === 0) return;
          last.current = fresh[fresh.length - 1].id;
          setMessages((old) => [...old, ...fresh].slice(-500));
        })
        .catch(() => { if (!cancelled) { setMessagesError(true); setLoadingMsgs(false); } })
        .finally(() => { pulling = false; });
    };
    refreshMessages.current = pull;
    pull();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") pull();
    }, OPEN_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, selected]);

  // Follow the conversation as it grows, unless you've scrolled up to read.
  React.useEffect(() => {
    const el = stream.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [messages, showConvo]);

  const incoming = canPost && <IncomingCalls key="calls" rooms={rooms} canApprove={canManageCrew} onAnswer={room => {
    setSelected(room);
    setShowConvo(true);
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
  const timeline = taskId ? messages.filter(m => referencesTask(m.text, taskId)) : messages;
  const listening = current?.agents.filter((a) => a.listening) ?? [];

  return (
    <div className="mx-auto flex h-full w-full max-w-6xl flex-col gap-5">
      <PageHeader
        title={task ? task.title : "Projects"}
        description={task ? "Task conversation in " + (current?.label || "this project") : "Talk to the agents working on a repository and see what each one brings back."}
      />

      {incoming}

      {roomsError && <p role="status" className="rounded-md border border-warning/40 p-3 text-sm">Room updates paused. Reconnecting to the daemon…</p>}
      {rooms === null ? (
        <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
          <Skeleton className="h-64" />
          <Skeleton className="h-96" />
        </div>
      ) : list.length === 0 ? (
        <div className="rounded-lg border border-dashed px-6 py-10">
          <div className="mx-auto max-w-lg space-y-4 text-center">
            <MessagesSquare className="mx-auto size-8 text-muted-foreground" />
            <p className="font-medium">{linkedVoice?.voice ? "Waiting for " + label(linkedVoice.voice) + " to join this room…" : "No room has been used yet"}</p>
            <div className="space-y-3 text-left text-[13px] text-muted-foreground">
              <p>
                Open two agents in the same project. In the one that should do the work, say{" "}
                <code className="font-mono text-foreground">/crossthreads listen</code>. In the other, say{" "}
                <code className="font-mono text-foreground">/crossthreads lead &lt;the task&gt;</code>. They find each other
                through the repository and the conversation appears here.
              </p>
              <p>Run this once so an agent that stops mid-task is woken when the reply arrives:</p>
              <CommandLine cmd="crossthreads hooks install" />
            </div>
          </div>
        </div>
      ) : (
        <div className={cn("grid min-h-[32rem] flex-1 gap-4 md:grid-cols-[16rem_1fr]", !taskId && "md:h-[calc(100vh-13rem)]")}>
          {/* Room list */}
          <nav
            aria-label="Rooms"
            className={cn("flex min-h-0 flex-col overflow-hidden rounded-lg border bg-card", showConvo && "hidden md:flex")}
          >
            <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">
              {list.length} room{list.length === 1 ? "" : "s"}
            </p>
            <ul className="min-h-0 flex-1 overflow-y-auto p-1.5 scrollbar-thin">
              {list.map((r) => {
                const on = r.room === selected;
                const live = r.agents.some((a) => a.listening);
                return (
                  <li key={r.room}>
                    <button
                      type="button"
                      aria-current={on ? "true" : undefined}
                      onClick={() => {
                        window.location.hash = "/rooms/" + encodeURIComponent(r.room);
                        setSelected(r.room);
                        setShowConvo(true);
                      }}
                      title={r.room}
                      className={cn(
                        "flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        on ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{r.label}</span>
                        {live && <Dot tone="success" pulse />}
                      </span>
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="truncate">
                          {r.agents.length > 0 ? r.agents.map((a) => projectAgentName(r.room, a.name)).join(", ") : "No agents yet"}
                        </span>
                        {r.last_ts > 0 && <span className="ml-auto shrink-0 tabular-nums">{since(r.last_ts)}</span>}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          {/* Conversation */}
          <section
            aria-label={current ? `Room ${current.label}` : "Room"}
            className={cn("flex min-h-[28rem] flex-col overflow-hidden rounded-lg border bg-card", !showConvo && "hidden md:flex")}
          >
            {current ? (
              <>
                <header className="space-y-2 border-b px-4 py-3">
                  <div className="flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="-ml-1.5 md:hidden"
                      onClick={() => setShowConvo(false)}
                      aria-label="Back to rooms"
                    >
                      <ArrowLeft />
                    </Button>
                    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={current.room}>
                      {current.label}
                    </h2>
                    <Badge variant={current.closed ? "success" : "secondary"} className="shrink-0 font-normal">
                      {current.closed
                        ? "Exchange closed"
                        : `${current.turns}${current.max_turns ? `/${current.max_turns}` : ""} turn${current.turns === 1 ? "" : "s"}`}
                    </Badge>
                  </div>
                  {(current.agents.length > 0 || current.claims.length > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {current.agents.map((a) => (
                        <span
                          key={a.name}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs",
                            a.listening ? "border-success/40 bg-success/10" : "text-muted-foreground",
                          )}
                          title={a.listening ? "Waiting for a message" : `Last seen ${since(a.seen)}`}
                        >
                          <Dot tone={a.listening ? "success" : "muted"} pulse={a.listening} />
                          {label(a.name)}
                          <span className="text-muted-foreground">{a.listening ? "listening" : since(a.seen)}</span>
                        </span>
                      ))}
                      {current.claims.map((c) => (
                        <span
                          key={c.path}
                          title={`${c.path} is claimed by ${label(c.holder)} until ${clock(c.expires)}`}
                          className="inline-flex items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs"
                        >
                          <Lock className="size-3 text-warning" />
                          <span className="font-mono">{c.path.split(/[\\/]/).slice(-2).join("/")}</span>
                          <span className="text-muted-foreground">
                            · {label(c.holder)} until {clock(c.expires)}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                  {taskId && <nav aria-label="Task workspace" className="flex flex-wrap items-center gap-2 text-xs">
                    <a className="font-medium text-primary underline" href={"#/rooms/" + encodeURIComponent(current.room)}>Full room</a>
                    <span aria-hidden="true">/</span><span>{task?.title || taskId}</span>
                  </nav>}
                  <div className={cn("overflow-y-auto scrollbar-thin", !taskId && "max-h-[25vh]")}>
                  {canManageCrew && <GrokBot key={current.room} room={current.room} tasks={current.tasks} selectedTask={taskId} onChanged={() => refresh().catch(() => setRoomsError(true))} />}
                  <CrewBoard
                    room={current.room}
                    tasks={current.tasks ?? []}
                    asksHere={canManageCrew ? current.asks_here : []}
                    agents={current.agents.map((a) => a.name)}
                    selectedTaskId={taskId || undefined}
                    canInspect={canManageCrew}
                    canEdit={canManageCrew}
                    onChanged={() => refresh().catch(() => setRoomsError(true))}
                    onError={onError}
                  />
                  </div>
                </header>

                <div
                  ref={stream}
                  aria-live="polite"
                  onScroll={(e) => {
                    const el = e.currentTarget;
                    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
                  }}
                  className={cn("min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4 scrollbar-thin", taskId && "min-h-36 max-h-[52vh]")}
                >
                  {loadingMsgs && timeline.length === 0 && (
                    <div className="space-y-3">
                      <Skeleton className="h-14 w-3/4" />
                      <Skeleton className="ml-auto h-10 w-1/2" />
                      <Skeleton className="h-16 w-2/3" />
                    </div>
                  )}
                  {messagesError && <p role="status" className="text-sm text-muted-foreground">Reconnecting to the conversation…</p>}
                  {!messagesError && !loadingMsgs && timeline.length === 0 && (
                    <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[13px] text-muted-foreground">
                      {taskId ? <p>Messages mentioning <code>{taskId}</code> appear here.</p> : listening.length > 0 ? (
                        <>
                          <Ear className="size-6 text-success" />
                          <p>
                            <span className="font-medium text-foreground">{listening.map((a) => label(a.name)).join(" and ")}</span>{" "}
                            {listening.length === 1 ? "is" : "are"} listening. Nothing has been said yet: the conversation
                            appears here when the other agent sends its first message.
                          </p>
                        </>
                      ) : (
                        <>
                          <MessagesSquare className="size-6" />
                          <p>Nothing has been said in this room yet.</p>
                        </>
                      )}
                    </div>
                  )}
                  {timeline.map((m, i) => {
                    const prev = timeline[i - 1];
                    const newDay = !prev || new Date(prev.ts * 1000).toDateString() !== new Date(m.ts * 1000).toDateString();
                    const grouped = !newDay && prev && prev.author === m.author && prev.human === m.human && prev.to === m.to && m.ts - prev.ts < 120;
                    const done = !m.human && /^\s*done/i.test(m.text);
                    return (
                      <React.Fragment key={m.id}>
                        {newDay && (
                          <div className="flex items-center gap-3 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                            <span className="h-px flex-1 bg-border" />
                            {dayLabel(m.ts)}
                            <span className="h-px flex-1 bg-border" />
                          </div>
                        )}
                        <div className={cn("flex gap-2.5", m.human && "flex-row-reverse", grouped && "-mt-1.5")}>
                          {grouped ? (
                            <span className="w-7 shrink-0" />
                          ) : (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold",
                                m.human ? "bg-primary text-primary-foreground" : authorTone(m.author),
                              )}
                            >
                              {m.human ? "You" : initials(label(m.device ? m.author + "@" + m.device : m.author))}
                            </span>
                          )}
                          <div className={cn("flex min-w-0 max-w-[85%] flex-col gap-1", m.human && "items-end")}>
                            {!grouped && (
                              <div className={cn("flex flex-wrap items-baseline gap-x-1.5 text-xs", m.human && "flex-row-reverse")}>
                                <span className="font-medium">{m.human ? "You" : label(m.device ? m.author + "@" + m.device : m.author)}</span>
                                {m.device && <span className="text-muted-foreground">@{m.device}</span>}
                                {m.to && <span className="text-muted-foreground">→ {label(m.to)}</span>}
                                <span className="tabular-nums text-muted-foreground">{clock(m.ts)}</span>
                              </div>
                            )}
                            <div
                              className={cn(
                                "whitespace-pre-wrap break-words rounded-lg border px-3 py-2 text-[13.5px] leading-relaxed",
                                m.human && "border-primary/20 bg-primary/10",
                                done && "border-success/30 bg-success/10",
                                !m.human && !done && "bg-background",
                              )}
                            >
                              {friendlyAgentText(m.text, label)}
                            </div>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })}
                </div>

                {unavailable ? <div role="status" className="space-y-2 border-t p-3 text-sm">
                  <p>{!task ? "This task is unavailable in this room." : "This review attachment is unavailable in this tab. Reopen it from the task inspector."}</p>
                  <a className="text-primary underline" href={task ? taskRoomLink(current.room,taskId) : "#/rooms/" + encodeURIComponent(current.room)}>{task ? "Open task conversation" : "Open full room"}</a>
                </div> : canPost ? (
                  <RoomComposer canUseModels={canManageCrew} key={JSON.stringify([current.room,taskId,reviewKey])} context={context} defaultRecipient={task?.owner || task?.created_by}
                    requestedVoice={review?.reviewer || roomLink?.voice || ""} room={current} messages={timeline} loading={loadingMsgs}
                    onSent={() => { stick.current = true; refreshMessages.current?.(); }} onError={onError} />
                ) : (
                  <p className="flex items-center gap-2 border-t bg-muted/30 px-4 py-3 text-[13px] text-muted-foreground">
                    <Smartphone className="size-4 shrink-0" />
                    Read-only on this phone. To step in from here, allow it in Devices → Phones on your computer.
                  </p>
                )}
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-sm text-muted-foreground">
                {linkedVoice?.voice && linkedVoice.room === selected ? "Waiting for " + label(linkedVoice.voice) + " to join this room…" : selected ? "This room is unavailable." : "Choose a room."}
                <Button variant="outline" size="sm" className="md:hidden" onClick={() => { setShowConvo(false); window.location.hash = "/rooms"; }}>Back to rooms</Button>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
