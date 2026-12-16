import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Circle, CircleDashed, CircleSlash, GitBranch, Loader2, OctagonAlert, Play, Users } from "lucide-react";
import { answerAgentRequest, createWorkspaceTask, updateRoomTask, type RoomTask, type TaskStatus } from "@/api";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { friendlyAgentText, useProjectAgentName } from "@/lib/projectAgents";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { TaskReview } from "./TaskReview";
import { workspaceLink } from "@/lib/workspace";
import { cn } from "@/lib/utils";

const ICON: Record<TaskStatus, React.ReactNode> = {
  todo: <Circle className="text-muted-foreground" />,
  doing: <Loader2 className="animate-spin text-primary" />,
  blocked: <OctagonAlert className="text-warning" />,
  done: <CheckCircle2 className="text-success" />,
  cancelled: <CircleSlash className="text-muted-foreground" />,
};

const TOOL_NAME: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  "grok-build": "Grok Build",
};

/**
 * A room's crew: who leads, which agent has which task (on which computer),
 * and how each is going. You can reassign a task or change its status.
 */
export function CrewBoard({
  room,
  tasks,
  asksHere = [],
  agents,
  canEdit,
  selectedTaskId,
  canInspect = false,
  onChanged,
  onError,
}: {
  room: string;
  tasks: RoomTask[];
  asksHere?: string[];
  agents: string[];
  canEdit: boolean;
  canInspect?: boolean;
  selectedTaskId?: string;
  onChanged: () => void;
  onError: (m: string) => void;
}) {
  const label = useProjectAgentName(room);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reviewId, setReviewId] = useState("");
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [createError, setCreateError] = useState("");
  const request = useRef({ payload:"", id:"" });
  useEffect(() => { setOpen(selectedTaskId || null); setReviewId(""); }, [room, selectedTaskId]);
  const review = tasks.find(t => t.id === reviewId);
  const visibleTasks = selectedTaskId ? tasks.filter(t => t.id === selectedTaskId) : tasks;
  async function createTask() {
    if (!title.trim() || busy) return;
    setBusy(true); setCreateError("");
    try {
      const payload = JSON.stringify([room, title.trim(), brief.trim()]);
      if (request.current.payload !== payload) request.current = {payload,id:crypto.randomUUID()};
      const {task} = await createWorkspaceTask(room, title.trim(), brief.trim(), request.current.id);
      setTitle(""); setBrief(""); setCreating(false); request.current = {payload:"",id:""}; onChanged();
      window.location.hash = workspaceLink(room, task.id);
    } catch (e) { setCreateError(String(e)); }
    finally { setBusy(false); }
  }
  if (!tasks.length && !canInspect) return null;
  const done = tasks.filter((t) => t.status === "done").length;
  const latestResult = tasks.filter(t => t.status === "done" && t.result.trim())
    .reduce<RoomTask | undefined>((latest, t) => !latest || t.updated > latest.updated ? t : latest, undefined);
  const leads = [...new Set(tasks.map((t) => t.created_by))];
  const owners = [...new Set([...agents, ...tasks.map((t) => t.owner).filter(Boolean)])].sort();

  async function change(t: RoomTask, c: { status?: TaskStatus; owner?: string }) {
    setBusy(true);
    try {
      await updateRoomTask(room, t.id, c);
      onChanged();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function answer(t: RoomTask, allow: boolean) {
    setBusy(true);
    try {
      await answerAgentRequest(t.id, allow);
      onChanged();
    } catch (e) {
      onError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const asks = tasks.filter((t) => asksHere.includes(t.id));

  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      {canInspect && <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-sm font-semibold">{selectedTaskId ? "Task workspace" : "Workspaces"}</span>
        <Button size="sm" variant="outline" onClick={() => setCreating(true)}>New workspace</Button>
      </div>}
      <Dialog open={creating} onOpenChange={v => { if (!busy) setCreating(v); }}>
        <DialogContent><DialogHeader><DialogTitle>New workspace</DialogTitle><DialogDescription>Create a task for this project. Its working copy and assignment can be set in the handoff review.</DialogDescription></DialogHeader>
          <label className="desk-field">Task title<Input value={title} maxLength={240} onChange={e => setTitle(e.target.value)} autoFocus/></label>
          <label className="desk-field">Brief<Textarea value={brief} onChange={e => setBrief(e.target.value)} rows={3}/></label>
          {createError && <p role="alert" className="text-sm text-destructive">{createError}</p>}
          <Button disabled={busy || !title.trim()} onClick={createTask}>{busy ? "Creating…" : "Create workspace"}</Button>
        </DialogContent>
      </Dialog>
      <Dialog open={!!review && canInspect} onOpenChange={v => { if (!v) setReviewId(""); }}>
        {review && <DialogContent className="max-w-2xl"><DialogHeader><DialogTitle>{review.title}</DialogTitle>
          <DialogDescription>Handoff review</DialogDescription></DialogHeader>
          <TaskReview key={review.id} room={room} task={review} agents={agents} onChanged={onChanged} onDiscuss={() => setReviewId("")}/>
        </DialogContent>}
      </Dialog>
      {asks.map((t) => (
        <div key={`ask-${t.id}`} className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <Play className="h-4 w-4 text-primary" />
            {label(t.created_by)} wants to start {TOOL_NAME[t.launch_tool ?? ""] ?? t.launch_tool} on this computer
          </div>
          <p className="text-xs text-muted-foreground">
            For “{t.title}” in <span className="font-mono">{room}</span>. It opens in a terminal, joins this project and
            takes the task. Nothing starts unless you allow it.
          </p>
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => answer(t, true)}>
              Allow and start
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => answer(t, false)}>
              Decline
            </Button>
          </div>
        </div>
      ))}
      <div className="flex items-center gap-2 text-xs">
        <Users className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="font-medium">Crew</span>
        <span className="text-muted-foreground">
          {leads.length ? "led by " + leads.map(alias => label(alias)).join(", ") + " · " : ""}{done}/{tasks.length} done
        </span>
        <div className="ml-auto h-1.5 w-24 overflow-hidden rounded-full bg-muted">
          <div className="h-full bg-success transition-all" style={{ width: `${tasks.length ? (done / tasks.length) * 100 : 0}%` }} />
        </div>
      </div>
      {!selectedTaskId && latestResult && <div className="rounded-md border border-success/25 bg-success/5 px-3 py-2">
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <CheckCircle2 className="size-3.5 text-success" />
          Latest result · {label(latestResult.owner) || "Crew"} <span aria-label="returned to">→</span> {label(latestResult.created_by)}
        </p>
        <p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-sm">{friendlyAgentText(latestResult.result, label)}</p>
      </div>}
      <ul className="space-y-1">
        {visibleTasks.map((t) => (
          <li key={t.id} className="rounded-md bg-background/60">
            <div
              role="button"
              tabIndex={0}
              onClick={() => setOpen(open === t.id ? null : t.id)}
              onKeyDown={(e) => e.key === "Enter" && setOpen(open === t.id ? null : t.id)}
              className="flex cursor-pointer items-center gap-2 px-2 py-1.5 text-sm [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0"
            >
              {ICON[t.status] ?? <CircleDashed />}
              <span className={cn("min-w-0 flex-1 truncate", t.status === "cancelled" && "line-through text-muted-foreground")}>
                {t.title}
              </span>
              {t.branch && (
                <span className="hidden shrink-0 items-center gap-1 font-mono text-[11px] text-muted-foreground sm:inline-flex">
                  <GitBranch className="!h-3 !w-3" />
                  {t.branch}
                </span>
              )}
              {t.launch_state === "requested" && (
                <span className="shrink-0 text-[11px] text-warning">waiting for approval</span>
              )}
              <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">
                {label(t.owner) || "unassigned"}
              </span>
            </div>
            {canInspect && <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
              <Button size="sm" variant={selectedTaskId ? "default" : "outline"} onClick={() => setReviewId(t.id)}>Review handoff</Button>
              {!selectedTaskId && <Button asChild size="sm" variant="ghost"><a href={workspaceLink(room,t.id)}>Open workspace</a></Button>}
            </div>}
            {open === t.id && (
              <div className="space-y-2 border-t px-3 py-2 text-xs">
                {t.brief && <p className="whitespace-pre-wrap text-muted-foreground">{friendlyAgentText(t.brief, label)}</p>}
                {t.files.length > 0 && (
                  <p className="font-mono text-[11px] text-muted-foreground">{t.files.join("  ")}</p>
                )}
                {t.branch && (
                  <p className="text-muted-foreground">
                    Branch <span className="font-mono">{t.branch}</span>
                    {t.worktree
                      ? <> in <span className="font-mono">{t.worktree}</span>{t.worktree_device ? ` on ${t.worktree_device}` : ""}</>
                      : " (worktree removed; ready to merge)"}
                  </p>
                )}
                {t.launch_state && t.launch_state !== "requested" && (
                  <p className="text-muted-foreground">
                    {TOOL_NAME[t.launch_tool ?? ""] ?? t.launch_tool} on {t.launch_device}: {t.launch_state}
                  </p>
                )}
                {t.result && (
                  <p className="whitespace-pre-wrap">
                    <span className="font-medium">Result: </span>
                    {friendlyAgentText(t.result, label)}
                  </p>
                )}
                {canEdit && (
                  <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect
                      className="h-7 text-xs"
                      value={t.status}
                      disabled={busy}
                      onChange={(e) => change(t, { status: e.target.value as TaskStatus })}
                      aria-label="Status"
                    >
                      {(["todo", "doing", "blocked", "done", "cancelled"] as TaskStatus[]).map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </NativeSelect>
                    <NativeSelect
                      className="h-7 text-xs"
                      value={t.owner}
                      disabled={busy}
                      onChange={(e) => change(t, { owner: e.target.value })}
                      aria-label="Assigned to"
                    >
                      <option value="">unassigned</option>
                      {owners.map((o) => (
                        <option key={o} value={o}>
                          {label(o)}
                        </option>
                      ))}
                    </NativeSelect>
                    <span className="text-muted-foreground">{t.id} · planned by {label(t.created_by)}{t.device ? ` on ${t.device}` : ""}</span>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
