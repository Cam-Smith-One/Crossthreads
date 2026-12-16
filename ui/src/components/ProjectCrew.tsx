import { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, FolderGit2, Headphones, Radio, Users } from "lucide-react";
import { chooseProjectFolder, crewSession, getRoomMessages, getRooms, recentFolders, type CrewLaunch, type CrewTool, type RoomMessage, type RoomView } from "@/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

const LABEL = { "claude-code": "Claude Code", codex: "Codex", "gemini-cli": "Gemini CLI" };
const TOOLS: CrewTool[] = ["claude-code", "codex", "gemini-cli"];
const DEFAULT_GOAL = "Ask your specialist to inspect this project’s README and name its main purpose. Bring me the answer and the file it came from. Keep the project read-only.";
const STORAGE = "ct-project-crew-run-v1";
type Run = {
  id: string;
  lead: CrewTool;
  specialist: CrewTool;
  goal: string;
  project: string;
  room: string;
  opened: CrewTool[];
};

function restore(): Run | null {
  try {
    const r = JSON.parse(sessionStorage.getItem(STORAGE) || "null");
    if (r && !r.specialist) r.specialist = r.lead === "codex" ? "claude-code" : "codex";
    return r && TOOLS.includes(r.specialist) && r.lead !== r.specialist && /^[a-f0-9]{16}$/.test(r.id) && TOOLS.includes(r.lead)
      && typeof r.project === "string" && typeof r.room === "string" && typeof r.goal === "string"
      && Array.isArray(r.opened) && r.opened.every((t: CrewTool) => TOOLS.includes(t)) ? r : null;
  } catch { return null; }
}
const alias = (tool: CrewTool, id: string) => tool.split("-")[0] + "-" + id;

function Receipt({ run }: { run: Run }) {
  const [room, setRoom] = useState<RoomView>();
  const [receipts, setReceipts] = useState<Record<string, RoomMessage>>({});
  const [offline, setOffline] = useState(false);
  const lead = alias(run.lead, run.id);
  const specialist = alias(run.specialist, run.id);

  useEffect(() => {
    let active = true;
    let fetching = false;
    let cursor = 0;
    async function poll() {
      if (fetching || document.hidden) return;
      fetching = true;
      try {
        const [rooms, messages] = await Promise.all([getRooms(), getRoomMessages(run.room, cursor)]);
        if (!active) return;
        setRoom(rooms.find(r => r.room === run.room));
        if (messages.length) cursor = messages[messages.length - 1].id;
        const newReceipts: Record<string, RoomMessage> = {};
        for (const m of messages) {
          if (m.author !== lead || m.human || !/^(human|you)$/.test(m.to || "")) continue;
          for (const id of m.text.match(/\btk_[a-z0-9]+\b/gi) ?? []) newReceipts[id] = m;
        }
        if (Object.keys(newReceipts).length) setReceipts(prev => ({ ...prev, ...newReceipts }));
        setOffline(false);
      } catch { if (active) setOffline(true); }
      finally { fetching = false; }
    }
    void poll();
    const timer = window.setInterval(poll, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, [run.room, lead]);

  const tasks = room?.tasks?.filter(t => t.created_by === lead && t.owner === specialist) ?? [];
  const done = tasks.find(t => t.status === "done" && t.result.trim());
  const blocked = tasks.find(t => t.status === "blocked");
  const returned = done && receipts[done.id];
  const complete = returned && returned.ts >= Math.floor(done.updated / 1000);
  const rows: [string, boolean][] = [
    [`${LABEL[run.lead]} joined`, !!room?.agents.some(a => a.name === lead) || !!tasks.length],
    [`${LABEL[run.specialist]} joined`, !!room?.agents.some(a => a.name === specialist)],
    [`${LABEL[run.lead]} handed off a task`, !!tasks.length],
    ["Specialist returned an answer", !!done],
    ["Lead reported back", !!complete],
  ];
  return <div className="space-y-3 rounded-lg border bg-muted/30 p-3" aria-live="polite">
    {rows.map(([label, ok]) => <div key={label} className="flex items-center gap-2 text-sm">
      {ok ? <Check className="size-4 text-success" aria-label="Complete" /> : <span className="mx-0.5 size-3 rounded-full border border-muted-foreground/50" aria-label="Waiting" />}
      {label}
    </div>)}
    {offline && <p className="text-xs text-warning">Room updates paused. Reconnecting…</p>}
    {blocked && <p className="text-sm text-warning">{blocked.result || "The specialist needs your input."}</p>}
    {done && <p className="text-xs text-muted-foreground">Task <code>{done.id}</code></p>}
    {done && <p className="max-h-32 overflow-auto whitespace-pre-wrap border-t pt-2 text-sm">{complete ? returned!.text : done.result}</p>}
  </div>;
}

export function ProjectCrew() {
  const [run, setRun] = useState<Run | null>(restore);
  const [open, setOpen] = useState(false);
  const [project, setProject] = useState("");
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const [lead, setLead] = useState<CrewTool>("claude-code");
  const [specialist, setSpecialist] = useState<CrewTool>("codex");
  const [folders, setFolders] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const lock = useRef(false);

  function save(next: Run | null) {
    setRun(next);
    try { if (next) sessionStorage.setItem(STORAGE, JSON.stringify(next)); else sessionStorage.removeItem(STORAGE); } catch { /* In-memory session still works. */ }
  }
  useEffect(() => {
    if (open && !run) recentFolders().then(setFolders).catch(() => {});
  }, [open, run]);

  async function browse() {
    if (lock.current) return;
    lock.current = true;
    setBusy("Choosing folder…");
    setError("");
    try {
      const folder = await chooseProjectFolder();
      if (folder) setProject(folder);
    } catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { lock.current = false; setBusy(""); }
  }

  async function start() {
    if (lock.current) return;
    lock.current = true;
    setError("");
    try {
      let next = run;
      if (!next) {
        setBusy("Checking both clients…");
        const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2, "0")).join("");
        const inspect = (tool: CrewTool) => crewSession(project.trim(), tool, lead, goal.trim(), id, false, tool === lead ? specialist : lead);
        const [a, b] = await Promise.all([inspect(specialist), inspect(lead)]);
        if (!a.room || a.room !== b.room || a.project !== b.project) throw new Error("The clients resolved different projects. Check the folder and try again.");
        next = { id, project: a.project, room: a.room, lead, specialist, goal: goal.trim(), opened: [] };
        save(next);
      }
      const pair: CrewTool[] = [next.specialist, next.lead];
      for (const tool of pair) {
        if (next.opened.includes(tool)) continue;
        setBusy(`Opening ${LABEL[tool]}…`);
        const joined: CrewLaunch = await crewSession(next.project, tool, next.lead, next.goal, next.id, true, tool === next.lead ? next.specialist : next.lead);
        if (joined.room !== next.room || joined.agent !== alias(tool, next.id)) throw new Error("The launch returned a different room or participant. Check the agent terminal.");
        next = { ...next, opened: [...next.opened, tool] };
        save(next);
      }
    } catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { lock.current = false; setBusy(""); }
  }

  const roomLink = run ? "#/rooms/" + encodeURIComponent(run.room) : "";
  return <Dialog open={open} onOpenChange={v => { if (!lock.current) setOpen(v); }}>
    <DialogTrigger asChild><Button className="desk-primary"><Users />{run ? "My project crew" : "Connect a project"}</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>{run ? "Your project crew" : "Connect a project"}</DialogTitle>
        <DialogDescription>{run ? "Follow this handoff live. Your agents’ terminal windows show sign-in, project trust and tool permission prompts." : "Open two coding agents in the same folder and watch your lead delegate the first task."}</DialogDescription>
      </DialogHeader>
      {run ? <>
        <div className="flex items-start gap-2 text-sm"><FolderGit2 className="mt-0.5 size-4 shrink-0" /><code className="break-all">{run.project}</code></div>
        <p className="break-all text-xs text-muted-foreground">
          {run.room.startsWith("path:") ? "Local project room" : run.room.startsWith("root:") ? "Git project room" : "Repository room"} · {run.room}
        </p>
        <p className="text-sm"><strong>{LABEL[run.lead]}</strong> leads · {LABEL[run.specialist]} assists</p>
        <Receipt key={run.id} run={run} />
        {run.opened.length === 2 && <div className="flex flex-wrap gap-2">
          <Button asChild><a href={roomLink}><Radio />Open conversation</a></Button>
          <Button asChild variant="outline"><a href={roomLink + "?voice=" + encodeURIComponent(alias(run.lead, run.id))}><Headphones />Talk to my lead</a></Button>
        </div>}
      </> : <>
        <div className="desk-field"><label htmlFor="crew-folder-path">Project folder on this computer</label>
          <div className="flex flex-wrap gap-2">
          <Input id="crew-folder-path" className="min-w-40 flex-1" list="crew-folders" value={project} disabled={!!busy} onChange={e => setProject(e.target.value)} placeholder="Absolute path to your project" autoFocus />
          {/Mac/i.test(navigator.platform) && <Button type="button" variant="outline" disabled={!!busy} onClick={browse}>
            <FolderGit2 />Choose folder…
          </Button>}
          </div>
          <datalist id="crew-folders">{folders.map(f => <option value={f} key={f} />)}</datalist>
        </div>
        <p className="text-xs text-muted-foreground">Both agents work in this folder and see saved edits immediately. A Git checkout also connects them to its repository room. Each CLI starts a fresh conversation with its own connectors, settings and permissions.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="desk-field">Lead agent<NativeSelect value={lead} disabled={!!busy} onChange={e => {
            const selected = e.target.value as CrewTool;
            if (selected === specialist) setSpecialist(lead);
            setLead(selected);
          }}>{TOOLS.map(tool => <option key={tool} value={tool}>{LABEL[tool]}</option>)}</NativeSelect></label>
          <label className="desk-field">Specialist<NativeSelect value={specialist} disabled={!!busy} onChange={e => setSpecialist(e.target.value as CrewTool)}>
            {TOOLS.filter(tool => tool !== lead).map(tool => <option key={tool} value={tool}>{LABEL[tool]}</option>)}
          </NativeSelect></label>
        </div>
        {(lead === "gemini-cli" || specialist === "gemini-cli") && <p className="text-xs text-muted-foreground">Gemini uses the project’s MCP settings. Crossthreads registers its local connection for this folder when you start the crew.</p>}
        <label className="desk-field">First assignment<Textarea rows={3} value={goal} disabled={!!busy} onChange={e => setGoal(e.target.value)} /></label>
      </>}
      {!busy && error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">{error}</p>}
      {(!run || run.opened.length < 2) && <Button disabled={!!busy || (!run && (!project.trim() || !goal.trim()))} onClick={start}>
        {busy || (run ? "Continue opening crew" : "Connect and start handoff")}<ArrowRight />
      </Button>}
      {run && !busy && <button className="justify-self-start text-xs text-muted-foreground underline" onClick={() => { setProject(run.project); setLead(run.lead); setSpecialist(run.specialist); save(null); setError(""); }}>Set up another crew</button>}
    </DialogContent>
  </Dialog>;
}
