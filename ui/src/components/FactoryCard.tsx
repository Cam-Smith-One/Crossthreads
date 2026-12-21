// "/factory <brief>" posts this card into the conversation instead of changing
// the composer. You check the roles and PR destination, allow checks and a
// draft PR, and start the run here (typed, or by voice). The composer stays the
// same box throughout.
import * as React from "react";
import { Headphones, Workflow, X } from "lucide-react";
import { factoryRuns, type RoomView } from "@/api";
import { FactoryFields, useFactoryRun } from "./FactoryBrief";
import { followFactoryTask } from "@/lib/followFactoryTask";
import { taskRoomLink } from "@/lib/reviewConversation";
import { MicrophoneTest } from "./MicrophoneTest";
import { Button } from "./ui/button";
import { Textarea } from "./ui/input";

export type FactoryCallSetup = { room: string; project: string; expected_base: string; expected_head: string; lead: string; worker: string; reviewer: string };

export function FactoryCard({ room, brief: initialBrief, canCall, onClose, onStarted, onCall, onFactoryTaskReady }: {
  room: RoomView;
  brief: string;
  /** Voice is available for a hands-free start. */
  canCall: boolean;
  onClose: () => void;
  onStarted: (notice: string) => void;
  onCall: (setup: FactoryCallSetup, brief: string) => void;
  onFactoryTaskReady?: (task: string) => Promise<boolean>;
}) {
  const run = useFactoryRun(room.room, true);
  const [brief, setBrief] = React.useState(initialBrief);
  const [busy, setBusy] = React.useState(false);
  const [testingMic, setTestingMic] = React.useState(false);
  const [error, setError] = React.useState("");
  const follow = React.useRef<AbortController>();
  React.useEffect(() => () => follow.current?.abort(), []);
  const tooLong = new TextEncoder().encode(brief.trim()).length > 8000;
  async function start() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const id = await run.submit(brief);
      const pending = new AbortController();
      follow.current = pending;
      const origin = window.location.href;
      const canFollow = () => !pending.signal.aborted && window.location.href === origin;
      onStarted("Factory run started. Its task thread opens when the lead assigns the work.");
      followFactoryTask(id, pending.signal, () => factoryRuns(room.room, undefined, id, pending.signal), async task => {
        if (onFactoryTaskReady && !await onFactoryTaskReady(task)) return false;
        if (!canFollow()) return true;
        if (document.querySelector('dialog[open], [role="dialog"][data-state="open"]')) return false;
        window.location.hash = taskRoomLink(room.room, task);
        return true;
      }, () => onStarted("The factory run finished or stopped before assigning a task."));
      onClose();
    } catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { setBusy(false); }
  }
  return <section className="factory-card" aria-label="Factory run">
    <header><Workflow size={15} aria-hidden /><strong>Factory run</strong><small>lead → worker → reviewer → draft PR</small>
      <button type="button" className="ct-icon-button ml-auto" aria-label="Cancel factory run" onClick={onClose}><X size={15} /></button></header>
    <Textarea aria-label="Factory brief" value={brief} rows={3} placeholder="Describe the change you want…" onChange={e => { setBrief(e.target.value); run.setAllowed(false); }} />
    {tooLong && <p role="alert" className="text-xs text-destructive">Shorten the brief to 8,000 UTF-8 bytes.</p>}
    <FactoryFields room={room} run={run} busy={busy} />
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <footer>
      <Button type="button" size="sm" disabled={busy || testingMic || !brief.trim() || tooLong || !run.allowed || !!run.issue || run.finding || !run.selected} onClick={start}>
        <Workflow />{busy ? "Starting…" : "Start run"}</Button>
      {canCall && <Button type="button" size="sm" variant="outline" disabled={busy || testingMic || !run.selected || run.finding || !!run.issue}
        onClick={() => { if (run.selected) onCall({ room: room.room, project: run.selected.path, expected_base: run.selected.base, expected_head: run.selected.head,
          lead: run.setup.lead.trim(), worker: run.setup.worker.trim(), reviewer: run.setup.reviewer.trim() }, brief); }}>
        <Headphones />Start by voice</Button>}
      <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
    </footer>
    {canCall && <details className="mt-3 border-t pt-2 text-xs">
      <summary className="cursor-pointer font-medium">Microphone check</summary>
      <div className="mt-2"><MicrophoneTest onBusyChange={setTestingMic}/></div>
    </details>}
  </section>;
}
