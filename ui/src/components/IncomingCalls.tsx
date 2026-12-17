import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, BellRing, PhoneIncoming } from "lucide-react";
import type { RoomView } from "@/api";
import { friendlyAgentText, useProjectAgentName } from "@/lib/projectAgents";
import { useReviewCalls } from "@/lib/reviewWatches";
import { workspaceLink } from "@/lib/workspace";
import { pendingCalls } from "@/lib/incomingCalls";
import { Button } from "@/components/ui/button";

const ENABLED = "ct-incoming-calls-v1";
const HANDLED = "ct-handled-calls-v1";

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Session state still works. */ }
}

function readHandled(): string[] {
  try {
    const parsed: unknown = JSON.parse(read(HANDLED) || "[]");
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : [];
  } catch { return []; }
}

export function IncomingCalls({ rooms, canApprove, onAnswer }: {
  rooms: RoomView[] | null;
  canApprove: boolean;
  onAnswer: (room: string) => void;
}) {
  const [enabled, setEnabled] = useState(() => read(ENABLED) === "on");
  const [handled, setHandled] = useState(readHandled);
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  const [quiet, setQuiet] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const reviews = useReviewCalls(enabled && canApprove);
  const calls = useMemo(() => pendingCalls(rooms ?? []).filter(call => canApprove || !call.approval), [rooms, canApprove]);
  const [ringingKey, setRingingKey] = useState("");
  const available = [...calls,...reviews].filter(call => !handled.includes(call.key));
  const next = enabled && visible && !busy && !quiet
    ? available.find(call => call.key === ringingKey) ?? available[0]
    : undefined;
  const label = useProjectAgentName(next?.room || "");
  useEffect(() => { if (next) setRingingKey(next.key); }, [next?.key]);

  useEffect(() => {
    const voice = (e: Event) => setBusy((e as CustomEvent).detail === true);
    const visibility = () => setVisible(!document.hidden);
    const sync = () => { setEnabled(read(ENABLED) === "on"); setHandled(readHandled()); };
    window.addEventListener("ct-voice-busy", voice);
    window.addEventListener("storage", sync);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("ct-voice-busy", voice);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("storage", sync);
      void audio.current?.close().catch(() => {});
      audio.current = null;
    };
  }, []);

  useEffect(() => {
    if (!quiet) return;
    const timer = window.setTimeout(() => setQuiet(false), 60_000);
    return () => window.clearTimeout(timer);
  }, [quiet]);

  const lastTone = useRef("");
  useEffect(() => {
    const ctx = audio.current;
    if (!next || !ctx || ctx.state !== "running" || next.key === lastTone.current) return;
    lastTone.current = next.key;
    [523, 659].forEach((hz, i) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + i * 0.18;
      oscillator.frequency.value = hz;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.06, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.25);
      oscillator.connect(gain).connect(ctx.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.26);
    });
  }, [next?.key]);

  function unlockAudio() {
    if (!window.AudioContext) return;
    try {
      audio.current ??= new AudioContext();
      void audio.current.resume().catch(() => {});
    } catch { /* The visual call also works without a sound device. */ }
  }

  // Browsers require a fresh user gesture to restore sound after a reload.
  useEffect(() => {
    if (!enabled) return;
    document.addEventListener("pointerdown", unlockAudio, { once: true });
    document.addEventListener("keydown", unlockAudio, { once: true });
    return () => {
      document.removeEventListener("pointerdown", unlockAudio);
      document.removeEventListener("keydown", unlockAudio);
    };
  }, [enabled]);

  function toggle() {
    if (!enabled) unlockAudio();
    write(ENABLED, enabled ? "off" : "on");
    setEnabled(!enabled);
  }

  function finish(answer: boolean) {
    if (!next) return;
    const keys = Array.from(new Set([...readHandled(), ...handled, next.key])).slice(-500);
    setHandled(keys);
    write(HANDLED, JSON.stringify(keys));
    setQuiet(true);
    if (answer) { onAnswer(next.room); window.location.hash = workspaceLink(next.room,next.task); }
  }

  return <>
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <Button size="sm" variant="outline" aria-pressed={enabled} onClick={toggle}>
        {enabled ? <BellRing /> : <Bell />} Agent calls {enabled ? "on" : "off"}
      </Button>
      <span>{canApprove ? "Ring here for blockers, launch approvals and watched PR checks." : "Ring here when a task is blocked."}</span>
    </div>
    {next && createPortal(<aside role="region" aria-label="Incoming agent call" className="fixed inset-x-3 bottom-20 z-50 mx-auto max-w-sm rounded-xl border border-primary/40 bg-background p-4 shadow-2xl md:inset-x-auto md:bottom-6 md:right-6">
      <div aria-live="polite" aria-atomic="true">
        <div className="flex items-center gap-2 text-xs font-medium text-primary"><PhoneIncoming className="size-4" /> Incoming agent call</div>
        <h2 className="mt-2 break-words text-lg font-semibold">{label(next.caller)} is calling</h2>
        <p className="break-words text-xs text-muted-foreground">{next.label}</p>
        <p className="mt-3 line-clamp-2 break-words text-sm font-medium">{next.title}</p>
        <p className="mt-1 line-clamp-3 break-words text-sm text-muted-foreground">{friendlyAgentText(next.reason, label)}</p>
      </div>
      <div className="mt-4 flex gap-2">
        <Button size="sm" onClick={() => finish(true)}>Open workspace</Button>
        <Button size="sm" variant="outline" onClick={() => finish(false)}>Dismiss</Button>
      </div>
    </aside>, document.body)}
  </>;
}
