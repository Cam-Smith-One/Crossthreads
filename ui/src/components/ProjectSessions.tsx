// The room's side panel "Sessions" tab: recorded CLI sessions for this
// repository, importing local Claude and Codex sessions, and the project's
// shared checkout. These used to sit in a separate Conversations column.
import { useEffect, useState } from "react";
import { FolderGit2, Search } from "lucide-react";
import { bindProjectFolder, chooseProjectFolder, crewProjectFolder, getProjectSubagents, getThreads, type RoomView, type ThreadSummary } from "@/api";
import { AgentMark } from "./AgentMark";
import { useProjectAgentName } from "@/lib/projectAgents";
import { projectRows, findProjectRows, type ProjectRow } from "@/lib/projectBrowser";
import { rememberCheckout } from "@/lib/workspace";
import { Button } from "./ui/button";
import "./project-threads.css";

export function ProjectSessions({ projectView, canIndex, onThread }: {
  projectView: RoomView; canIndex: boolean;
  onThread: (target: { id: string; device?: string | null }) => void;
}) {
  const room = projectView.room;
  const name = useProjectAgentName(room);
  const [query, setQuery] = useState("");
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [notice, setNotice] = useState("Loading recorded sessions…");
  const [indexing, setIndexing] = useState(false);
  useEffect(() => {
    let active = true;
    getThreads(room).then(result => {
      if (!active) return;
      setThreads(result.threads);
      setNotice(result.unreachable.length ? "Some paired devices are offline." : "");
    }).catch(() => { if (active) setNotice("Could not load sessions. Reopen this tab to retry."); });
    return () => { active = false; };
  }, [room]);
  async function indexSessions() {
    setIndexing(true);
    try {
      await getProjectSubagents(room, undefined, true);
      const result = await getThreads(room);
      setThreads(result.threads);
      setNotice(result.unreachable.length ? "Some paired devices are offline." : "");
    } catch {
      setNotice("Could not index project sessions. Try again.");
    } finally { setIndexing(false); }
  }
  const sessions = findProjectRows(projectRows(projectView, threads, name), query).filter(r => r.kind === "thread");
  return <div className="space-y-4">
    <section className="project-recorded" aria-label="Recorded sessions">
      <h3 className="text-sm font-semibold">Recorded sessions</h3>
      <label className="project-browser-search"><Search size={15} /><input type="search" aria-label="Find recorded sessions"
        placeholder="Find a session" value={query} onChange={e => setQuery(e.target.value)} /></label>
      <nav className="project-browser-results" aria-label="Recorded sessions">
        {sessions.map(row => <SessionRow key={row.id + "/" + (row.device || "")} row={row} onOpen={() => onThread({ id: row.id, device: row.device })} />)}
        {!sessions.length && !notice && <p>{query ? "No matching sessions." : "No sessions recorded for this project."}</p>}
        {notice && <p role="status">{notice}</p>}
      </nav>
      {canIndex && <Button size="sm" variant="outline" disabled={indexing || notice.startsWith("Loading")} onClick={indexSessions}>
        {indexing ? "Importing sessions…" : "Import local Claude and Codex sessions"}</Button>}
    </section>
    {canIndex && <ProjectFolder room={room} />}
  </div>;
}

function SessionRow({ row, onOpen }: { row: ProjectRow; onOpen: () => void }) {
  const tool = row.tools?.[0];
  const tech = tool === "codex" || tool === "claude-code" || tool === "gemini-cli" || tool === "grok-build" ? tool : undefined;
  return <button className="project-browser-row" title={row.title + " · " + row.detail} onClick={onOpen}>
    <AgentMark agent={tool} tech={tech} />
    <span className="project-browser-label"><strong>{row.title}</strong><small>{row.detail}</small></span>
  </button>;
}

function ProjectFolder({ room }: { room: string }) {
  const [folder, setFolder] = useState<string | null>();
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    const sync = () => crewProjectFolder(room).then(r => { if (current) setFolder(r.folder); }).catch(() => { if (current) setFolder(null); });
    void sync();
    window.addEventListener("focus", sync);
    return () => { current = false; window.removeEventListener("focus", sync); };
  }, [room]);
  async function save() {
    if (!draft.trim() || busy) return;
    setBusy(true); setError("");
    try {
      const result = await bindProjectFolder(room, draft.trim());
      setFolder(result.folder); rememberCheckout(room, result.folder); setEditing(false);
    } catch (err) { setError(String(err).replace(/^Error:\s*/, "")); } finally { setBusy(false); }
  }
  async function browse() {
    setBusy(true); setError("");
    try { const chosen = await chooseProjectFolder(); if (chosen) setDraft(chosen); }
    catch (err) { setError(String(err).replace(/^Error:\s*/, "")); } finally { setBusy(false); }
  }
  return <section className="space-y-2 text-sm" aria-label="Project folder">
    <h3 className="flex items-center gap-2 font-semibold"><FolderGit2 size={15} />Shared checkout</h3>
    {editing ? <form className="project-folder-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label>Local Git checkout<input autoFocus value={draft} disabled={busy} onChange={e => setDraft(e.target.value)} /></label>
      <div className="flex flex-wrap gap-2">{/Mac/i.test(navigator.platform) && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={browse}>Browse…</Button>}
        <Button type="submit" size="sm" disabled={busy || !draft.trim()}>Connect</Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button></div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </form> : <>
      <p className="break-all text-muted-foreground">{folder === undefined ? "Finding folder…" : folder || "Choose the Git checkout your agents will share."}</p>
      <Button size="sm" variant="outline" onClick={() => { setDraft(folder || ""); setError(""); setEditing(true); }}>{folder ? "Change folder" : "Connect folder"}</Button>
    </>}
  </section>;
}
