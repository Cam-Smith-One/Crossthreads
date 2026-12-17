import { AgentMark } from "./AgentMark";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, FolderGit2, Headphones, Plus, Radio, Users, X } from "lucide-react";
import { chooseProjectFolder, crewProjectFolder, crewSession, getRoomMessages, getRooms, gitCheckouts, type CrewTool, type ProjectMember, type RoomMessage, type RoomView } from "@/api";
import { GitProjectPicker, rememberGitCandidate } from "./GitProjectPicker";
import { friendlyAgentText, projectAgentName, saveProjectAgentNames, useProjectAgentName } from "@/lib/projectAgents";
import { rememberCheckout } from "@/lib/workspace";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

const LABEL = { "claude-code": "Claude Code", codex: "Codex", "gemini-cli": "Gemini CLI", "grok-build": "Grok Build" };
const TOOLS = Object.keys(LABEL) as CrewTool[];
const DEFAULT_GOAL = "Read this project’s README and tell me what the project does. Cite the file you used and leave the project unchanged.";
const STORAGE = "ct-project-crew-run-v1";
const toolAlias = (tool: CrewTool) => tool.split("-")[0];
const address = (member: ProjectMember, id: string) => member.alias + "-" + id;
type Team = { members: ProjectMember[]; lead: string };
type Run = Team & { id: string; goal: string; project: string; room: string; opened: string[] };

function defaultMember(tool: CrewTool, members: ProjectMember[]): ProjectMember {
  const base = toolAlias(tool);
  let alias = base;
  let index = 1;
  while (members.some(m => m.alias === alias)) alias = base + "-" + ++index;
  let name: string = LABEL[tool];
  let suffix = 1;
  while (members.some(m => m.name === name)) name = LABEL[tool] + " " + ++suffix;
  return { tool, alias, name };
}

function validTeam(value: Partial<Team>): value is Team {
  return Array.isArray(value.members) && value.members.length > 0 && value.members.length <= 16
    && value.members.every(m => m && TOOLS.includes(m.tool) && typeof m.name === "string" && m.name.trim()
      && /^[a-z][a-z0-9_-]{0,31}$/.test(m.alias))
    && new Set(value.members.map(m => m.alias)).size === value.members.length
    && value.members.some(m => m.alias === value.lead);
}

function restore(storage: string): Run | null {
  try {
    const r = JSON.parse(sessionStorage.getItem(storage) || "null");
    if (!r || !/^[a-f0-9]{16}$/.test(r.id) || typeof r.project !== "string" || typeof r.room !== "string"
      || typeof r.goal !== "string" || !Array.isArray(r.opened)) return null;
    if (!r.members && TOOLS.includes(r.lead)) {
      const partner = r.specialist || (r.lead === "codex" ? "claude-code" : "codex");
      if (!TOOLS.includes(partner)) return null;
      r.members = [defaultMember(r.lead, []), defaultMember(partner, [])];
      r.lead = toolAlias(r.lead);
      r.opened = r.opened.filter((t: CrewTool) => TOOLS.includes(t)).map(toolAlias);
    }
    return validTeam(r) ? r as Run : null;
  } catch { return null; }
}

const profileKey = (path: string) => "ct-project-team:" + path;
function savedTeam(path: string): Team | null {
  try {
    const entry = JSON.parse(localStorage.getItem(profileKey(path)) || "null");
    const room: unknown = entry?.room;
    const id: unknown = entry?.id;
    if (!entry || !validTeam(entry)) return null;
    return { lead: entry.lead, members: entry.members.map(m => ({
      ...m, name: typeof room === "string" && typeof id === "string" ? projectAgentName(room, address(m, id), m.name) : m.name,
    })) };
  } catch { return null; }
}

function remember(run: Run, enteredPath: string) {
  saveProjectAgentNames(run.room, Object.fromEntries(run.members.map(m => [address(m, run.id), m.name])));
  try {
    const team = JSON.stringify({ members: run.members, lead: run.lead, room: run.room, id: run.id });
    rememberGitCandidate(run.project);
    localStorage.setItem(profileKey(run.project), team);
    if (enteredPath !== run.project) localStorage.setItem(profileKey(enteredPath), team);
  } catch { /* A temporary browser session can still launch agents. */ }
}

function Receipt({ run }: { run: Run }) {
  const [room, setRoom] = useState<RoomView>();
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [offline, setOffline] = useState(false);
  const display = useProjectAgentName(run.room);
  const lead = run.lead + "-" + run.id;
  useEffect(() => {
    let active = true;
    let fetching = false;
    let cursor = 0;
    async function poll() {
      if (fetching || document.hidden) return;
      fetching = true;
      try {
        const [rooms, updates] = await Promise.all([getRooms(), getRoomMessages(run.room, cursor)]);
        if (!active) return;
        setRoom(rooms.find(r => r.room === run.room));
        if (updates.length) {
          cursor = updates[updates.length - 1].id;
          const humanReplies = updates.filter(m => m.author === lead && !m.human && /^(human|you)$/.test(m.to || ""));
          if (humanReplies.length) setMessages(old => [...old, ...humanReplies]);
        }
        setOffline(false);
      } catch { if (active) setOffline(true); }
      finally { fetching = false; }
    }
    void poll();
    const timer = window.setInterval(poll, 1500);
    return () => { active = false; window.clearInterval(timer); };
  }, [run.room, lead]);
  const tasks = (room?.tasks ?? []).filter(t => t.created_by === lead && run.members.some(m => address(m, run.id) === t.owner));
  const replies = messages.filter(m => run.members.length === 1 || tasks.some(t => t.status === "done" && m.text.split(/[^\w]+/).includes(t.id)));
  const reply = replies[replies.length - 1];
  return <div className="space-y-2 rounded-lg border bg-muted/30 p-3" aria-live="polite">
    {run.members.map(m => {
      const alias = address(m, run.id);
      const agent = room?.agents.find(a => a.name === alias);
      const joined = !!agent || tasks.some(t => t.owner === alias && t.status === "done");
      return <div key={alias} className="flex items-center gap-2 text-sm">
        {joined ? <Check className="size-4 text-success" /> : <span className="mx-0.5 size-3 rounded-full border" />}
        <AgentMark tech={m.tool}/><strong>{display(alias, m.name)}</strong><span className="text-muted-foreground">{agent?.listening ? "listening now" : joined ? "joined" : run.opened.includes(m.alias) ? "terminal opened · waiting to join" : "waiting to open"}</span>
      </div>;
    })}
    {room && run.members.some(m => run.opened.includes(m.alias) && !room.agents.some(a => a.name === address(m,run.id))) &&
      <p className="text-xs text-muted-foreground">Check the newly opened agent terminal for folder trust, sign-in or tool access. This list updates when the agent joins the project.</p>}
    {tasks.map(t => <div key={t.id} className="border-t pt-2 text-sm"><span className="font-medium">{display(t.owner)}</span> · {t.status} · {friendlyAgentText(t.title, display)}
      {t.result && <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{friendlyAgentText(t.result, display)}</p>}</div>)}
    {reply && <p className="whitespace-pre-wrap border-t pt-2 text-sm"><strong>{display(lead)}</strong> · {friendlyAgentText(reply.text, display)}</p>}
    {offline && <p className="text-xs text-warning">Project updates paused. Reconnecting…</p>}
  </div>;
}

export function ProjectCrew({ room, newProject = false, voiceStandby=false }: { room?: string; newProject?: boolean; voiceStandby?:boolean } = {}) {
  const storage = (room ? STORAGE + ":" + room : STORAGE) + (voiceStandby ? ":voice" : "");
  const [run, setRun] = useState<Run | null>(() => restore(storage));
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"project" | "agents">("project");
  const [project, setProject] = useState("");
  const [teamProject, setTeamProject] = useState("");
  const [goal, setGoal] = useState(DEFAULT_GOAL);
  const [members, setMembers] = useState<ProjectMember[]>(() => [defaultMember("claude-code", []), defaultMember("codex", [])]);
  const [lead, setLead] = useState("claude");
  const [folders, setFolders] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [gitBusy, setGitBusy] = useState(false);
  const lock = useRef(false);
  const [checks, setChecks] = useState<{key: string; rows: {name:string; error?:string}[]}>();
  const checkKey = JSON.stringify([project.trim(),members,lead,goal.trim()]);
  const display = useProjectAgentName(run?.room ?? "");

  function save(next: Run | null) {
    setRun(next);
    try { if (next) sessionStorage.setItem(storage, JSON.stringify(next)); else sessionStorage.removeItem(storage); } catch { /* Storage is optional. */ }
  }
  useEffect(() => {
    if (open && !run) gitCheckouts([]).then(result=>setFolders(result.folders)).catch(() => {});
  }, [open, run]);

  useEffect(() => {
    if (!open || run || !room) return;
    let active = true;
    crewProjectFolder(room).then(({folder}) => {
      if (active && folder) setProject(current => current || folder);
    }).catch(() => {});
    return () => { active = false; };
  }, [open, room, run]);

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

  async function chooseAgents() {
    if (lock.current) return;
    lock.current = true;
    setBusy("Checking repository…");
    setError("");
    try {
      const {folder:path} = await crewProjectFolder(room || "", project.trim());
      if (!path) throw new Error("Choose a local Git checkout.");
      setProject(path);
      if (path !== teamProject) {
        const team = savedTeam(path);
        setMembers(team?.members ?? (room && !voiceStandby ? [defaultMember("claude-code", [])] : [defaultMember("claude-code", []), defaultMember("codex", [])]));
        setLead(team?.lead ?? "claude");
        setTeamProject(path);
      }
      setStep("agents");
    } catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { lock.current = false; setBusy(""); }
  }

  function remove(alias: string) {
    const remaining = members.filter(m => m.alias !== alias);
    setMembers(remaining);
    if (lead === alias) setLead(remaining[0].alias);
  }

  async function prepareTeam() {
    setChecks(undefined);
    const roster = members.map(m => ({ ...m, name: m.name.trim() }));
    const names = roster.map(m => m.name.normalize("NFKC").toLocaleLowerCase());
    if (names.some(n => !n) || new Set(names).size !== names.length) throw new Error("Give each agent a distinct name so you can address it by voice.");
    const leader = roster.find(m => m.alias === lead)!;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2, "0")).join("");
    setBusy("Checking your agents…");
    const results = await Promise.allSettled(roster.map(m => crewSession(project.trim(), m, leader, roster, voiceStandby ? "" : goal.trim(), id, false, room, voiceStandby)));
    const rows = results.map((r,i) => ({name:roster[i].name, error:r.status === "rejected" ? String(r.reason).replace(/^Error:\s*/, "") : undefined}));
    setChecks({key:checkKey,rows});
    const receipts = results.flatMap(r => r.status === "fulfilled" ? [r.value] : []);
    if (receipts.length !== roster.length) throw new Error("Resolve the setup issues above or remove the unavailable agents, then check again.");
    const first = receipts[0];
    if (room && first.room !== room) throw new Error("Choose a local checkout of this project. The selected folder belongs to a different project.");
    if (!first.room || receipts.some((r, i) => r.room !== first.room || r.project !== first.project || r.agent !== address(roster[i], id)))
      throw new Error("The agents resolved different projects or addresses. Check the folder and try again.");
    return { id, project:first.project, room:first.room, lead, members:roster, goal:voiceStandby ? "" : goal.trim(), opened:[] as string[] };
  }
  async function checkAgents() {
    if (lock.current) return;
    lock.current=true; setError("");
    try { await prepareTeam(); } catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { lock.current=false; setBusy(""); }
  }

  async function start() {
    if (lock.current) return;
    lock.current = true;
    setError("");
    try {
      let next = run;
      if (!next) {
        next = await prepareTeam();
        remember(next, project.trim());
        rememberCheckout(next.room, next.project);
        save(next);
      }
      const leader = next.members.find(m => m.alias === next!.lead)!;
      for (const member of [...next.members.filter(m => m.alias !== leader.alias), leader]) {
        if (next.opened.includes(member.alias)) continue;
        setBusy("Opening " + member.name + "…");
        const result = await crewSession(next.project, member, leader, next.members, next.goal, next.id, true, next.room, voiceStandby);
        if (result.room !== next.room || result.agent !== address(member, next.id)) throw new Error("The launch returned a different project or participant. Check the agent terminal.");
        next = { ...next, opened: [...next.opened, member.alias] };
        save(next);
      }
    } catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { lock.current = false; setBusy(""); }
  }

  const roomLink = run ? "#/rooms/" + encodeURIComponent(run.room) : "";
  const ready = run && run.opened.length === run.members.length;
  const disabled = !!busy || gitBusy;
  return <Dialog open={open} onOpenChange={v => {
    if (lock.current || gitBusy) return;
    if (v && newProject && ready) {
      setRun(null); setProject(""); setTeamProject(""); setStep("project"); setError("");
    }
    setOpen(v);
  }}>
    <DialogTrigger asChild>{newProject ? <Button size="icon-sm" variant="ghost" aria-label="Connect another project" title="Connect another project"><Plus/></Button> : <Button className={room ? undefined : "desk-primary"} variant={room ? "outline" : "default"} size={room ? "sm" : "default"}><Users />{voiceStandby ? (run ? "Manage voice crew" : "Connect a voice crew") : run ? "My project crew" : room ? "Connect agents" : "Connect a project"}</Button>}</DialogTrigger>
    <DialogContent className="max-h-[88dvh] max-w-xl overflow-y-auto">
      <DialogHeader><DialogTitle>{voiceStandby ? "Connect project voice crew" : run ? "Your project crew" : step === "project" ? "Connect a project" : "Your project agents"}</DialogTitle>
        <DialogDescription>{run ? "Follow the conversation here. Sign-in and tool approval prompts appear in each agent’s terminal."
          : step === "project" ? "Choose a local Git checkout or clone a repository. Your agents will work from its root folder." : "Give each agent a name you’ll remember when you talk to it."}</DialogDescription>
      </DialogHeader>
      {run ? <>
        <p className="flex items-center gap-2 text-sm"><FolderGit2 className="size-4 shrink-0" /><span className="break-all">{run.project}</span></p>
        <Receipt key={run.id} run={run} />
        {ready && <div className="flex flex-wrap gap-2"><Button asChild><a href={roomLink} onClick={() => setOpen(false)}><Radio />Open project workspace</a></Button>
          <Button asChild variant="outline"><a onClick={() => setOpen(false)} href={roomLink + "?voice=" + encodeURIComponent(run.lead + "-" + run.id)}><Headphones />Talk to {display(run.lead + "-" + run.id, run.members.find(m => m.alias === run.lead)?.name)}</a></Button></div>}
      </> : step === "project" ? <>
        <GitProjectPicker onSelect={setProject} onBusyChange={setGitBusy} disabled={!!busy} />
        <div className="desk-field"><label htmlFor="crew-folder-path">Project folder</label>
          <div className="flex flex-wrap gap-2">
            <Input id="crew-folder-path" className="min-w-40 flex-1" list="crew-folders" value={project} disabled={disabled} onChange={e => setProject(e.target.value)} placeholder="Path inside your local Git checkout" />
            {/Mac/i.test(navigator.platform) && <Button type="button" variant="outline" disabled={disabled} onClick={browse}><FolderGit2 />Browse…</Button>}
          </div><datalist id="crew-folders">{folders.map(f => <option value={f} key={f} />)}</datalist>
        </div>
        <Button disabled={disabled || !project.trim()} onClick={chooseAgents}>{busy || "Choose agents"}<ArrowRight /></Button>
      </> : <>
        <button type="button" disabled={disabled} onClick={() => setStep("project")} className="flex items-center gap-2 break-all text-left text-xs text-muted-foreground"><ArrowLeft className="size-4 shrink-0" />{project}</button>
        <fieldset disabled={disabled} className="space-y-2"><legend className="mb-2 text-sm font-medium">Agents</legend>
          {members.map((m, i) => <div key={m.alias} className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/25 p-2.5">
            <label className="desk-field min-w-28 flex-1"><span className="text-xs"><AgentMark tech={m.tool}/> Agent</span><NativeSelect aria-label={"Agent " + (i+1) + " CLI"} value={m.tool} onChange={e => {
              const tool = e.target.value as CrewTool;
              const next = defaultMember(tool, members.filter(other => other !== m));
              const keepName = m.name !== LABEL[m.tool] && !new RegExp("^" + LABEL[m.tool] + " [0-9]+$").test(m.name);
              setMembers(members.map(other => other === m ? {...m, tool, name: keepName ? m.name : next.name} : other));
            }}>{TOOLS.map(tool => <option key={tool} value={tool}>{LABEL[tool]}</option>)}</NativeSelect></label>
            <label className="desk-field min-w-28 flex-1"><span className="text-xs">Name</span><Input aria-label={"Agent " + (i+1) + " name"} maxLength={120} value={m.name} onChange={e => setMembers(members.map(other => other === m ? {...m, name: e.target.value} : other))} /></label>
            {members.length > 1 && <Button variant="ghost" size="icon" aria-label={"Remove " + (m.name || "agent")} onClick={() => remove(m.alias)}><X /></Button>}
          </div>)}
          <Button type="button" size="sm" variant="outline" disabled={members.length >= 16} onClick={() => {
            const tool = TOOLS.find(t => !members.some(m => m.tool === t)) ?? "codex";
            setMembers([...members, defaultMember(tool, members)]);
          }}><Plus />Add agent</Button>
        </fieldset>
        {members.length > 1 && <label className="desk-field">Who should lead?<NativeSelect value={lead} disabled={disabled} onChange={e => setLead(e.target.value)}>{members.map(m => <option key={m.alias} value={m.alias}>{m.name || LABEL[m.tool]}</option>)}</NativeSelect></label>}
        <p className="text-xs text-muted-foreground">Agents share the selected folder and keep their own connectors and permissions.{members.some(m => m.tool === "gemini-cli") && " Gemini adds its room connection to .gemini/settings.json."}{members.some(m => m.tool === "grok-build") && " Grok adds its room connection to .grok/config.toml."}</p>
        {voiceStandby ? <p className="text-sm">These agents open in their own terminals and listen for messages in this project.</p> : <label className="desk-field">First assignment<Textarea rows={2} value={goal} disabled={disabled} onChange={e => setGoal(e.target.value)} /></label>}
        <div className="grid gap-2 rounded-lg border bg-muted/25 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">Agent readiness</span>
            <Button variant="outline" size="sm" disabled={disabled || (!voiceStandby && !goal.trim()) || members.some(m => !m.name.trim())} onClick={checkAgents}>Check agents</Button></div>
          {checks?.key === checkKey ? <ul aria-live="polite" className="space-y-1 text-xs">{checks.rows.map(r=><li key={r.name} className={r.error ? "text-destructive" : ""}><strong>{r.name}</strong> · {r.error || "CLI ready to open"}</li>)}</ul> :
            <p className="text-xs text-muted-foreground">Check the project folder and selected CLIs without opening a terminal. You can confirm your account after launch.</p>}
        </div>
      </>}
      {!busy && error && <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">{error}</p>}
      {!ready && (run || step === "agents") && <Button disabled={disabled || (!run && ((!voiceStandby && !goal.trim()) || members.some(m => !m.name.trim())))} onClick={start}>
        {busy || (run ? "Continue opening agents" : voiceStandby ? "Start voice crew" : "Start project")}<ArrowRight /></Button>}
      {run && !busy && <button className="justify-self-start text-xs text-muted-foreground underline" onClick={() => {
        setProject(run.project); setMembers(savedTeam(run.project)?.members ?? run.members); setLead(run.lead); setStep("project"); save(null); setError("");
      }}>{room ? "Connect more agents" : "Connect another project"}</button>}
    </DialogContent>
  </Dialog>;
}
