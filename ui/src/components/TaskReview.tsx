import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, ChevronDown, ExternalLink, FolderOpen, GitBranch, GitPullRequest, Headphones, RefreshCw } from "lucide-react";
import { chooseProjectFolder, getTaskChanges, getTaskGitEvidence, requestWorkspaceReview, assignWorkspace, type RoomTask, type TaskChanges } from "@/api";
import { friendlyAgentText, useProjectAgentName } from "@/lib/projectAgents";
import { openReviewConversation } from "@/lib/reviewConversation";
import { isReviewWatched, watchReview } from "@/lib/reviewWatches";
import { projectCheckout, rememberCheckout } from "@/lib/workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

type GitEvidence = Awaited<ReturnType<typeof getTaskGitEvidence>>;
function safeLink(url?: string) {
  try { return url && new URL(url).protocol === "https:" ? url : undefined; } catch { return undefined; }
}

export function TaskReview({ room, task, agents, onChanged, onDiscuss }: {
  room: string; task: RoomTask; agents: string[]; onChanged: () => void; onDiscuss: () => void;
}) {
  const label = useProjectAgentName(room);
  const [folder, setFolder] = useState(() => projectCheckout(room) ?? "");
  const [changes, setChanges] = useState<TaskChanges>();
  const [git, setGit] = useState<GitEvidence>();
  const [busy, setBusy] = useState("");
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [checksPaused, setChecksPaused] = useState(false);
  const [readAt, setReadAt] = useState(0);
  const [commentId, setCommentId] = useState("");
  const [includeDiff, setIncludeDiff] = useState(false);
  const [watched, setWatched] = useState(() => isReviewWatched(room,task.id));
  const peers = [...new Set([...agents, task.owner, task.created_by])].filter(a => a && !/^(you|human)$/.test(a));
  const key = "ct-reviewer:" + room + ":" + task.id;
  const [reviewer, setReviewer] = useState(() => {
    try { const prior = localStorage.getItem(key); if (prior && peers.includes(prior)) return prior; } catch { /* Optional. */ }
    return peers.find(a => a === task.created_by) || peers.find(a => a !== task.owner) || peers[0] || "";
  });
  const [assignee, setAssignee] = useState([task.owner,...peers].find(p => p && !p.includes("/")) || "");
  const sequence = useRef(0);
  const assignment = useRef({payload:"", id:""});
  const reviewRequest = useRef({ payload:"", id:"" });
  async function requestReview() {
    if (!changes?.head || !changes.base || !changes.project || !reviewer || busy) return;
    const payload = JSON.stringify([task.id,reviewer,changes.head,changes.base]);
    if (reviewRequest.current.payload !== payload) reviewRequest.current = {payload,id:crypto.randomUUID()};
    setBusy("Requesting review…"); setProblem(""); setNotice("");
    try {
      setChanges(await requestWorkspaceReview(room,task.id,changes.project,reviewer,changes.head,changes.base,reviewRequest.current.id));
      setNotice("Review requested from " + label(reviewer) + ".");
    } catch (e) { setProblem(String(e)); }
    finally { setBusy(""); }
  }
  function chooseReviewer(value: string) {
    setReviewer(value);
    try { localStorage.setItem(key, value); } catch { /* Session state still works. */ }
  }
  async function inspect(project: string, action?: "create" | "open") {
    const n = ++sequence.current;
    setProblem(""); setNotice(""); setBusy(action === "create" ? "Creating worktree…" : "Reading workspace…");
    setGit(undefined); setChecksPaused(false); setCommentId(""); setIncludeDiff(false); setChanges(undefined);
    try {
      const result = await getTaskChanges(room, task.id, {project:project || undefined, ...(action ? {[action]:true} : {})});
      if (sequence.current !== n) return;
      setChanges(result); setReadAt(Date.now());
      if (result.project) { setFolder(result.project); rememberCheckout(room, result.project); }
      if (action === "create") onChanged();
      if (result.project && result.branch) {
        setBusy("Checking pull request…");
        const evidence = await getTaskGitEvidence(result.project, task.id);
        if (sequence.current === n) setGit(evidence);
      }
    } catch (e) { if (sequence.current === n) setProblem(String(e).replace(/^Error:\s*/, "")); }
    finally { if (sequence.current === n) setBusy(""); }
  }
  useEffect(() => {
    void inspect(folder);
    return () => { sequence.current++; };
    // Each task gets an immediate read followed by bounded background refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, task.id]);
  useEffect(() => {
    if (busy || !changes?.project) return;
    const project = changes.project;
    let active = true, polling = false;
    async function refreshLocal() {
      if (document.hidden || polling) return;
      polling = true;
      try {
        const updated = await getTaskChanges(room,task.id,{project});
        if (active) { setChanges(updated); setReadAt(Date.now()); }
      } catch { if (active) setReadAt(0); }
      finally { polling = false; }
    }
    const timer = window.setInterval(refreshLocal, 10000);
    return () => { active=false; window.clearInterval(timer); };
  }, [room,task.id,changes?.project,busy]);
  useEffect(() => {
    const project = changes?.project;
    if (busy || !project || !changes?.branch) return;
    let mounted = true;
    let pending = false;
    const refresh = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const latest = await getTaskGitEvidence(project, task.id);
        if (mounted) { setGit(latest); setChecksPaused(false); }
      } catch {
        if (mounted) setChecksPaused(true);
      } finally { pending = false; }
    };
    const timer = window.setInterval(refresh, 45000);
    return () => { mounted = false; window.clearInterval(timer); };
  }, [busy, changes?.project, changes?.branch, task.id]);
  async function delegate() {
    if (!changes?.worktree || !assignee) return;
    setBusy("Sending assignment…"); setProblem(""); setNotice("");
    try {
      const payload = JSON.stringify([room,task.id,assignee,changes.branch]);
      if (assignment.current.payload !== payload) assignment.current = {payload,id:crypto.randomUUID()};
      setChanges(await assignWorkspace(room,task.id,folder,assignee,assignment.current.id));
      setNotice("Assignment sent to " + label(assignee) + "."); onChanged();
    } catch (e) { setProblem(String(e)); }
    finally { setBusy(""); }
  }
  const pr = git?.pr;
  const latestReview = changes?.reviews?.[0];
  const sameRevision = !!latestReview && readAt > 0 && !changes?.dirty && changes?.branch === "ct/" + task.id
    && latestReview.head === changes.head && latestReview.base === changes.base;
  const failed = pr && !pr.stale && pr.head_sha === changes?.head ? pr.checks.filter(c => c.state === "failed") : [];
  const decision = failed?.length ? "Failed checks: " + failed.map(c => c.name).join(", ")
    : latestReview && !sameRevision ? "Refresh the review for the current working copy."
    : latestReview?.state === "changes_requested" ? label(latestReview.reviewer) + " requested changes."
    : latestReview?.state === "requested" ? "Waiting for " + label(latestReview.reviewer) + " to review this commit."
    : latestReview?.state === "approved" ? label(latestReview.reviewer) + " approved commit " + latestReview.head.slice(0,10) + "."
    : "";
  const selected = pr?.comments.find(c => String(c.id) === commentId);
  function discuss() {
    if (!reviewer) return;
    openReviewConversation({room, taskId:task.id, taskTitle:task.title, reviewer, branch:changes?.branch || task.branch || "",
      commit:changes?.head || "", ...(includeDiff && changes?.diff ? {diff:changes.diff} : {}),
      ...(selected ? {comment:{id:String(selected.id),body:selected.body,path:selected.path || undefined,line:selected.line ?? undefined}} : {})});
    onDiscuss();
  }
  return <div className="grid gap-4 text-sm">
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"><span>{task.status}</span><span>·</span>
      <span>{label(task.owner) || "Unassigned"}</span><span>·</span><code>{task.id}</code>
      <Button size="sm" variant="ghost" className="ml-auto" disabled={!!busy} onClick={() => inspect(folder)}><RefreshCw />Refresh</Button></div>
    {decision && <p role="status" className="rounded-lg border-l-2 border-primary bg-muted/30 px-3 py-2 font-medium">{decision}</p>}
    {(task.result || task.brief) && <div className="rounded-lg border bg-muted/30 p-3">
      <h3 className="mb-1 text-xs font-semibold">{task.result ? "Returned answer" : "Assignment"}</h3>
      <p className="max-h-44 overflow-auto whitespace-pre-wrap break-words">{friendlyAgentText(task.result || task.brief, label)}</p></div>}

    <section className="grid gap-2">
      <h3 className="flex items-center gap-2 font-semibold"><GitBranch size={16}/>Working copy</h3>
      {changes?.branch && <p className="flex flex-wrap items-center gap-2"><code className="rounded bg-muted px-2 py-1">{changes.branch}</code>
        {changes.head && <code title={changes.head}>{changes.head.slice(0,10)}</code>}
        {changes.commit_author && <span className="text-xs text-muted-foreground">Committed by {changes.commit_author}</span>}
        {changes.dirty && <span className="text-xs text-warning">Uncommitted edits</span>}
        {changes.worktree && <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => inspect(folder, "open")}><FolderOpen/>Show folder</Button>}</p>}
      {(!changes?.project || problem) && <div className="flex flex-wrap items-end gap-2">
        <label className="desk-field min-w-32 flex-1">Project checkout<Input placeholder="Absolute checkout path" value={folder} disabled={!!busy} onChange={e => setFolder(e.target.value)} /></label>
        {/Mac/i.test(navigator.platform) && <Button size="sm" variant="outline" disabled={!!busy} onClick={async () => {
          try { const path = await chooseProjectFolder(); if (path) await inspect(path); } catch (e) { setProblem(String(e)); }
        }}>Browse…</Button>}
        <Button size="sm" variant="outline" disabled={!folder || !!busy} onClick={() => inspect(folder)}>Use checkout</Button>
      </div>}
      {!changes?.worktree && changes && <Button className="justify-self-start" size="sm" variant="outline" disabled={!!busy || !folder}
        onClick={() => inspect(folder, "create")}><GitBranch/>{changes.branch ? "Reopen task worktree" : "Create task worktree"}</Button>}
      {changes?.worktree && <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Assign workspace to" className="w-auto" value={assignee} disabled={!!busy} onChange={e => setAssignee(e.target.value)}>
          {!assignee && <option value="">Select agent</option>}{peers.filter(p => !p.includes("/")).map(p => <option key={p} value={p}>{label(p)}</option>)}
        </NativeSelect>
        <Button size="sm" variant="outline" disabled={!assignee || !!busy} onClick={delegate}>Send assignment<ArrowUpRight/></Button>
      </div>}
      {changes?.branch && <details className="rounded-lg border p-3">
        <summary className="cursor-pointer font-medium">Changes · {changes.files.length} {changes.truncated ? "listed files" : changes.files.length === 1 ? "file" : "files"}</summary>
        {changes.base && <p className="mt-2 text-xs text-muted-foreground">Compared with {changes.base_source === "worktree_creation" ? "worktree start" : "merge base"} <code>{changes.base.slice(0,10)}</code></p>}
        <ul className="my-2 font-mono text-xs">{changes.files.map(path => <li className="break-all" key={path}>{path}</li>)}</ul>
        {changes.diff ? <pre className="max-h-80 overflow-auto rounded bg-muted p-2 text-xs">{changes.diff}</pre> : <p className="text-xs">No tracked patch available.</p>}
        {changes.truncated && <p className="text-xs text-muted-foreground">Preview limited. Open the working copy for the full change.</p>}
      </details>}
    </section>
    {git && <section className="grid gap-2 border-t pt-3">
      <h3 className="flex items-center gap-2 font-semibold"><GitPullRequest size={16}/>Pull request and checks</h3>
      {checksPaused && <p role="status" className="text-xs text-muted-foreground">GitHub updates paused. Showing the last check.</p>}
      {(pr || watched) && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={watched}
        onChange={e => { try { watchReview({room,task:task.id,project:folder,reviewer:reviewer || task.owner,title:task.title},e.target.checked); setWatched(e.target.checked); }
          catch { setProblem("Browser storage is unavailable. Could not save this watch."); } }}/>Watch this task for agent calls when checks fail or changes are requested</label>}
      {pr ? <>
        <p><a href={safeLink(pr.url)} target="_blank" rel="noreferrer" className="font-medium text-primary">#{pr.number} {pr.title} <ExternalLink className="inline size-3"/></a></p>
        <p className="text-xs text-muted-foreground">{pr.draft ? "Draft" : pr.state} · {pr.review_decision || "No review decision"} · GitHub head <code>{pr.head_sha.slice(0,10)}</code></p>
        {git.message && <p className="text-xs text-warning">{git.message}</p>}
        {!pr.stale && pr.head_sha !== changes?.head && <p className="text-xs text-warning">The local revision has changed since the pull request was checked.</p>}
        {changes?.diff && <p className="text-xs text-muted-foreground">GitHub reports checks on committed code. The diff preview can also contain local edits.</p>}
        {pr.checks.length ? <ul className="divide-y rounded-lg border px-3">{pr.checks.map((check,i) => <li className="flex items-center justify-between gap-2 py-2 text-xs" key={i}>
          <a href={safeLink(check.url)} target="_blank" rel="noreferrer">{check.name}</a><span className={check.state === "failed" ? "text-destructive" : check.state === "passed" ? "text-success" : ""}>{check.state}</span>
        </li>)}</ul> : <p className="text-xs text-muted-foreground">No checks reported.</p>}
        {pr.comments.length > 0 && <label className="desk-field">Review comment<NativeSelect value={commentId} onChange={e=>setCommentId(e.target.value)}>
          <option value="">Choose a comment to discuss</option>{pr.comments.map(c => <option key={c.id} value={c.id}>{c.author} · {c.path || c.body.slice(0,72)}</option>)}
        </NativeSelect></label>}
        {selected && <blockquote className="whitespace-pre-wrap border-l-2 pl-3"><span className="mb-1 block text-xs text-muted-foreground">{selected.path}{selected.line ? ":" + selected.line : ""}{selected.outdated ? " · outdated" : ""} · <a className="underline" href={safeLink(selected.url)} target="_blank" rel="noreferrer">View on GitHub</a></span>{selected.body}</blockquote>}
      </> : <p className="text-xs text-muted-foreground">{git.message || "No pull request found for this task branch."}</p>}
    </section>}
    {busy && <p role="status" className="text-xs text-muted-foreground">{busy}</p>}
    {notice && <p role="status" className="flex items-center gap-2 text-xs"><CheckCircle2 size={14}/>{notice}</p>}
    {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    <section className="grid gap-2 border-t pt-3">
      {changes?.reviews?.length ? <div className="grid gap-2">
        <h3 className="font-semibold">Review history</h3>
        {changes.reviews.map(review => {
          const current = review.head === changes.head && review.base === changes.base && !changes.dirty && changes.branch === "ct/" + task.id;
          return <div key={review.id} className="rounded-lg border p-2 text-xs">
            <strong>{label(review.reviewer)}</strong> · {review.state.replace(/_/g," ")} · <code title={review.head}>{review.head.slice(0,10)}</code>
            <span className="ml-2 text-muted-foreground">{!readAt ? "Revision unverified" : current ? "Current revision" : "Earlier revision"}</span>
            {review.assignee && <p>Assigned to {label(review.assignee)} when reviewed</p>}
            {review.response && <p className="whitespace-pre-wrap">{review.response.split("\n").slice(1).join("\n")}</p>}
          </div>;
        })}
      </div> : null}
      <label className="desk-field">Discuss with<NativeSelect value={reviewer} onChange={e => chooseReviewer(e.target.value)}>
        {!reviewer && <option value="">Choose an agent</option>}{peers.map(p => <option key={p} value={p}>{label(p)}</option>)}
      </NativeSelect></label>
      {changes?.worktree && reviewer && !reviewer.includes("/") && <div className="space-y-1">
        <Button type="button" variant="outline" size="sm" disabled={!!busy || changes.dirty || !changes.head || changes.branch !== "ct/" + task.id}
          onClick={requestReview}>Request commit review</Button>
        {changes.dirty && <p className="text-xs text-muted-foreground">Commit the working changes to request a decision for this revision.</p>}
      </div>}
      {changes?.diff && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={includeDiff} onChange={e => setIncludeDiff(e.target.checked)}/>Attach diff excerpt</label>}
      <Button disabled={!reviewer || !!busy} onClick={discuss}><Headphones/>Talk to {label(reviewer) || "reviewer"}<ChevronDown/></Button>
    </section>
  </div>;
}
