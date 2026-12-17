import { useRef, useState } from "react";
import { ArrowRight, AudioLines, BookOpen, Check, Copy, FolderGit2, Radio, Send, GitPullRequest } from "lucide-react";
import { postToRoom, type RoomView } from "@/api";
import { useProjectAgentName } from "@/lib/projectAgents";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Textarea, Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { GrokBot } from "./GrokBot";
import { ModelParticipant } from "./ModelParticipant";
import { ProjectCrew } from "./ProjectCrew";
import "./agent-desk.css";

/** Compose a real addressed room message, or take a brief into a new agent session. */
function BriefComposer({ rooms, onError }: { rooms: RoomView[]; onError: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [roomId, setRoomId] = useState("");
  const agentName = useProjectAgentName(roomId);
  const [lead, setLead] = useState("Claude");
  const [partners, setPartners] = useState("");
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [copied, setCopied] = useState(false);
  const [manualCopy, setManualCopy] = useState(false);
  const selected = rooms.find(r => r.room === roomId);
  const listeners = selected?.agents.filter(a => a.listening) ?? [];
  const validLead = !!lead.trim() && (!roomId || listeners.some(a => a.name === lead));
  const collaborators = partners.split(",").map(name => name.trim()).filter(Boolean);
  const suggested = (selected ? selected.agents.map(agent => agent.name) : ["Claude", "Codex", "Grok"])
    .filter(name => name.toLowerCase() !== lead.trim().toLowerCase());
  const ready = validLead && !!goal.trim();
  const brief = `Act as my lead, ${lead.trim()}, in the Crossthreads room for this project.\n\n${goal.trim()}${partners.trim() ? `\n\nCoordinate with ${partners.trim()}. Use crossthreads_handoff for each specialist and crossthreads_handoff_result to collect each reply.` : ""}\n\nBring the results and any decision you need back to me here.`;

  function selectRoom(id: string) {
    setRoomId(id);
    setLead(rooms.find(r => r.room === id)?.agents.find(a => a.listening)?.name ?? "Claude");
  }

  async function submit() {
    if (!ready || pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      if (roomId) {
        await postToRoom(roomId, brief, lead);
        setOpen(false);
        setGoal("");
        window.location.hash = "/rooms/" + encodeURIComponent(roomId);
      } else {
        try {
          await navigator.clipboard.writeText(brief);
          setCopied(true);
        } catch {
          setManualCopy(true);
        }
      }
    } catch (e) { onError(String(e)); }
    finally { pending.current = false; setBusy(false); }
  }

  return <Dialog open={open} onOpenChange={v => {
    if (pending.current) return;
    if (v && !roomId && !goal.trim()) selectRoom(rooms.find(r => r.agents.some(a => a.listening))?.room ?? "");
    setCopied(false);
    setManualCopy(false);
    setOpen(v);
  }}>
    <DialogTrigger asChild><Button className="desk-secondary"><Send /> Brief a lead</Button></DialogTrigger>
    <DialogContent onChange={() => setCopied(false)}>
      <DialogHeader><DialogTitle>Brief a lead agent</DialogTitle>
        <DialogDescription>Your lead coordinates the crew and brings the result back to you.</DialogDescription>
      </DialogHeader>
      <label className="desk-field">Destination
        <NativeSelect value={roomId} onChange={e => selectRoom(e.target.value)} disabled={busy}>
          <option value="">My agent’s chat</option>
          {rooms.filter(r => r.room === roomId || r.agents.some(a => a.listening)).map(r => <option key={r.room} value={r.room}>{r.label}</option>)}
          {roomId && !selected && <option value={roomId}>Project unavailable</option>}
        </NativeSelect>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="desk-field">Lead agent
          {roomId ? <NativeSelect value={lead} onChange={e => setLead(e.target.value)} disabled={busy}>
            {!validLead && <option value={lead}>Choose a listening agent</option>}
            {listeners.map(a => <option key={a.name} value={a.name}>{agentName(a.name)}</option>)}
          </NativeSelect> : <Input value={lead} onChange={e => setLead(e.target.value)} placeholder="Claude" />}
        </label>
        <label className="desk-field">Collaborators <span className="sr-only">(optional)</span>
          <Input value={partners} onChange={e => setPartners(e.target.value)} placeholder="e.g. Codex, Grok" disabled={busy} />
        </label>
      </div>
      {suggested.length > 0 && <div className="flex flex-wrap gap-1.5" role="group" aria-label="Suggested collaborators">
        {suggested.map(name => {
          const chosen = collaborators.some(agent => agent.toLowerCase() === name.toLowerCase());
          return <Button type="button" size="sm" variant={chosen ? "secondary" : "outline"} key={name}
            aria-pressed={chosen} disabled={busy} onClick={() => {
              setCopied(false);
              setPartners((chosen ? collaborators.filter(agent => agent.toLowerCase() !== name.toLowerCase()) : [...collaborators, name]).join(", "));
            }}>{chosen && <Check />}{roomId ? agentName(name) : name}</Button>;
        })}
      </div>}
      <label className="desk-field">What should they work on?
        <Textarea value={goal} onChange={e => setGoal(e.target.value)} rows={4} placeholder="Give the crew a goal and tell them what a good result looks like." disabled={busy} />
      </label>
      <p className="text-sm text-muted-foreground" aria-live="polite">{roomId ? "The brief goes to your lead in this project’s conversation." : `Paste the brief into ${lead.trim() || "your agent"}’s chat with Crossthreads connected and the project open.`}</p>
      {manualCopy && !roomId && <label className="desk-field">Select and copy your brief
        <Textarea readOnly rows={4} value={brief} onFocus={e => e.target.select()} autoFocus />
      </label>}
      <Button onClick={submit} disabled={!ready || busy}>{roomId ? <Send /> : copied ? <Check /> : <Copy />}
        {busy ? "Working…" : roomId ? "Send brief and open project" : copied ? "Brief copied" : "Copy crew brief"}
      </Button>
    </DialogContent>
  </Dialog>;
}

export function AgentDesk({ rooms, canPost, canLaunch, onError }: { canLaunch: boolean; rooms: RoomView[] | null; canPost: boolean; onError: (m: string) => void }) {
  const live = rooms?.filter(r => r.agents.some(a => a.listening)) ?? [];
  const first = live[0];
  const roomUrl = first ? "#/rooms/" + encodeURIComponent(first.room) : "#/rooms";
  return <section className="agent-desk" aria-labelledby="desk-title">
    <header className="desk-heading">
      <div className="desk-label"><AudioLines size={16} /> Crossthreads</div>
      <div className="desk-presence" data-live={Boolean(first)}>
        <Radio size={14} /><span>{rooms === null ? "Checking projects…" : first ? `${live.length} live ${live.length === 1 ? "project" : "projects"}` : "No terminals listening"}</span>
        {first && <a href={roomUrl} title={first.label}><span>{first.label}</span><ArrowRight size={12} /></a>}
      </div>
    </header>
    <div className="desk-intro">
      <div className="desk-copy">
        <h1 id="desk-title">Agent desk</h1>
        <p>Connect a project, choose a lead, and follow the crew’s tasks and reviews in Projects.</p>
      </div>
      <div className="thread-weave" aria-hidden="true" />
    </div>
    <div className="desk-actions">
      {canLaunch && <ProjectCrew />}
      {canLaunch && <ModelParticipant />}
      {canLaunch && <GrokBot />}
      {canPost && <BriefComposer rooms={rooms ?? []} onError={onError} />}
      <Button asChild variant="outline" className="desk-room"><a href="#/rooms"><FolderGit2 /> Open Projects</a></Button>
    </div>
    {canLaunch && <div className="desk-help"><Dialog>
      <DialogTrigger asChild><Button variant="link" size="sm"><BookOpen/>Setup guide</Button></DialogTrigger>
      <DialogContent><DialogHeader><DialogTitle>Set up your first project</DialogTitle>
        <DialogDescription>Start with one local agent or add a second agent to try a handoff.</DialogDescription></DialogHeader>
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          <li><strong>Prepare your agents.</strong> Install the command-line apps you want to use. Open each once in a terminal and sign in with your account.</li>
          <li><strong>Connect a project.</strong> Choose the repository’s local checkout from Projects, name your agents and pick a lead. Use <strong>Check agents</strong> to verify the folder and CLIs before opening any terminals.</li>
          <li><strong>Start project.</strong> Try the suggested README assignment. Approve any sign-in or tool prompts in the terminals and keep them open while the crew works.</li>
          <li><strong>Open Projects.</strong> Choose your project to see its conversation and task workspaces. Open a task to inspect its changes or ask a reviewer. Use the voice picker to talk directly to an agent.</li>
        </ol>
        <div className="flex flex-wrap gap-2"><Button asChild variant="outline"><a href="#/settings/start">Open setup settings</a></Button><Button asChild variant="outline"><a href="#/rooms">Open Projects</a></Button></div>
      </DialogContent>
    </Dialog>
      <Dialog>
        <DialogTrigger asChild><Button variant="link" size="sm"><GitPullRequest/>Software factory update</Button></DialogTrigger>
        <DialogContent>
          <DialogHeader><DialogTitle>Software factory update</DialogTitle>
            <DialogDescription>Follow a change from its first brief to the reviewed commit.</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-3 pl-5 text-sm">
            <li>Connect a Git project, choose your lead and give each teammate a name you can use in chat or voice.</li>
            <li>Watch the lead hand work to a teammate in the project conversation. Open the task to see its checkout, branch and changes.</li>
            <li>Ask a teammate to review the commit. The task keeps the decision alongside the commit they inspected and shows when the branch has moved.</li>
            <li>Once the branch has a GitHub pull request, inspect its checks and discuss a review comment with your team.</li>
          </ul>
          <Button asChild variant="outline"><a href="#/rooms">Open Projects</a></Button>
        </DialogContent>
      </Dialog>
    </div>}
  </section>;
}
