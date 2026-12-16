import * as React from "react";
import { ArrowLeft, Mic, Phone, PhoneOff, Send, Square, Volume2 } from "lucide-react";
import { getRoomProviders, sendProviderTurn, type RoomProvider, postToRoom, type RoomView, type RoomMessage } from "@/api";
import { ModelParticipant, PROVIDERS } from "./ModelParticipant";
import { isVoiceReply } from "@/lib/roomVoice";
import { useProjectAgentName, spokenAgentText, voiceHandoff } from "@/lib/projectAgents";
import { RoomAgentNames } from "./RoomAgentNames";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

interface Recognition {
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

function readDrafts(room: string): { target: string; texts: Record<string, string> } {
  try {
    const saved = JSON.parse(sessionStorage.getItem("ct-room-drafts:" + room) || "null");
    if (saved && typeof saved.target === "string" && saved.texts && typeof saved.texts === "object")
      return { target: saved.target, texts: Object.fromEntries(Object.entries(saved.texts).filter((e): e is [string,string] => typeof e[1] === "string")) };
  } catch { /* Session storage is optional. */ }
  return { target: "", texts: {} };
}

export function RoomComposer({ canUseModels = false, requestedVoice = "", room, messages, loading, onSent, onError }: {
  requestedVoice?: string;
  canUseModels?: boolean;
  room: RoomView;
  messages: RoomMessage[];
  loading: boolean;
  onSent: () => void;
  onError: (message: string) => void;
}) {
  const label = useProjectAgentName(room.room);
  const [initialDrafts] = React.useState(() => readDrafts(room.room));
  const [route, setRoute] = React.useState([requestedVoice || initialDrafts.target]);
  const target = route[route.length - 1];
  const [voiceChoice, setVoiceChoice] = React.useState("");
  const [callLead, setCallLead] = React.useState("");
  const [drafts, setDrafts] = React.useState(initialDrafts.texts);
  const draft = Object.hasOwnProperty.call(drafts, target) ? drafts[target] : "";
  function setDraft(update: React.SetStateAction<string>) {
    setDrafts(previous => {
      const current = Object.hasOwnProperty.call(previous, target) ? previous[target] : "";
      const text = typeof update === "function" ? update(current) : update;
      const next = { ...previous, [target]: text };
      if (!text) delete next[target];
      return next;
    });
  }
  React.useEffect(() => {
    try {
      const key = "ct-room-drafts:" + room.room;
      if (Object.keys(drafts).length) sessionStorage.setItem(key, JSON.stringify({ target, texts: drafts }));
      else sessionStorage.removeItem(key);
    } catch { /* Keep drafts in memory if the browser cannot save them. */ }
  }, [room.room, target, drafts]);
  const [sending, setSending] = React.useState(false);
  const [recording, setRecording] = React.useState(false);
  const [readAloud, setReadAloud] = React.useState(false);
  const [inCall, setInCall] = React.useState(false);
  const live = React.useRef(true);
  const latestId = messages.reduce((id, m) => m.room === room.room ? Math.max(id, m.id) : id, 0);
  const reviewedVoice = React.useRef(false);
  const [voiceOptions, setVoiceOptions] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const mic = React.useRef<Recognition | null>(null);
  const cursor = React.useRef(0);
  const speech = window as SpeechWindow;
  const Recognizer = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;

  const voiceSupported = Boolean(Recognizer && "speechSynthesis" in window);
  const [models, setModels] = React.useState<RoomProvider[]>([]);
  const pendingTurn = React.useRef({ payload: "", id: "" });
  React.useEffect(() => {
    if (!canUseModels) return;
    let active = true;
    getRoomProviders().then(r => { if (active) setModels(r.providers ?? []); }).catch(() => {});
    return () => { active = false; };
  }, [canUseModels]);
  const readyModels = models.filter(m => m.ready && m.author);
  const people = room.agents.filter(a => !a.name.startsWith("provider/")).map(a => ({
    name: a.name, label: label(a.name), listening: a.listening, status: a.listening ? "listening" : "away",
  })).concat(readyModels.map(m => ({
    name: m.author, label: label(m.author, m.model), listening: true, status: PROVIDERS[m.id],
  })));
  const roster = React.useRef(people);
  roster.current = people;
  const available = people.filter(agent => agent.listening);
  const assignedTasks = (room.tasks ?? []).filter(t => (t.status === "todo" || t.status === "doing") && readyModels.some(m => m.author === t.owner));

  async function post(text: string, to: string, taskId?: string) {
    if (!to.startsWith("provider/")) return postToRoom(room.room, text, to || undefined);
    const model = readyModels.find(m => m.author === to);
    if (!model) throw new Error("This model has changed. Choose an available participant.");
    const payload = JSON.stringify([room.room, to, text, taskId]);
    if (pendingTurn.current.payload !== payload) pendingTurn.current = {payload, id: crypto.randomUUID()};
    const reply = await sendProviderTurn(model.id, room.room, text, pendingTurn.current.id, to, taskId);
    pendingTurn.current = {payload: "", id: ""};
    return reply.reply_id;
  }
  async function answerTask(id: string, owner: string) {
    if (sending) return;
    setSending(true);
    try { await post("Answer this assigned task for its lead.", owner, id); onSent(); }
    catch (e) { onError(String(e)); }
    finally { setSending(false); }
  }
  // Prefer the recipient of the latest human brief when opening a room.
  const recentRecipient = [...messages].reverse().find(m =>
    m.room === room.room && m.human && available.some(agent => agent.name === m.to))?.to;
  const preferredVoice = voiceChoice || requestedVoice || target || recentRecipient || available[0]?.name || "";
  const voiceTarget = inCall ? target : people.find(agent => agent.name.toLowerCase() === preferredVoice.toLowerCase())?.name || preferredVoice;
  React.useEffect(() => {
    setVoiceChoice("");
    if (requestedVoice) setRoute([requestedVoice]);
  }, [requestedVoice]);
  const voiceListening = available.some(agent => agent.name === voiceTarget);
  const busyTarget = voiceTarget && !voiceListening;

  function startCall() {
    if (!voiceSupported || !voiceListening) return;
    cursor.current = latestId;
    setReadAloud(false);
    setVoiceOptions(false);
    setCallLead(voiceTarget);
    setRoute([voiceTarget]);
    setNotice("");
    setInCall(true);
  }
  const voiceBusy = recording || inCall;
  React.useEffect(() => {
    if (!voiceBusy) return;
    window.dispatchEvent(new CustomEvent("ct-voice-busy", { detail: true }));
    return () => { window.dispatchEvent(new CustomEvent("ct-voice-busy", { detail: false })); };
  }, [voiceBusy]);
  React.useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      if (mic.current) {
        mic.current.onresult = mic.current.onerror = mic.current.onend = null;
        mic.current.abort();
      }
    };
  }, []);
  React.useEffect(() => {
    if (readAloud || inCall) return () => window.speechSynthesis.cancel();
  }, [readAloud, inCall]);
  React.useEffect(() => {
    if ((!readAloud && !inCall) || loading || recording) return;
    for (const message of messages) {
      if (message.room !== room.room || message.id <= cursor.current) continue;
      cursor.current = message.id;
      const audible = inCall ? isVoiceReply(message, target, messages) : !message.human && (!target || message.author === target);
      if (audible) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(label(message.device ? message.author + "@" + message.device : message.author) + ". " + spokenAgentText(message.text, label)));
      }
    }
  }, [inCall, readAloud, loading, messages, room.room, room.agents, target, recording, label]);

  function dictate(direct = false) {
    if (mic.current) { mic.current.stop(); return; }
    if (!Recognizer) return;
    window.speechSynthesis?.cancel();
    const session = new Recognizer();
    mic.current = session;
    session.lang = navigator.language;
    let spoken = "";
    session.onresult = (e) => {
      const transcript = Array.from(e.results, result => result[0].transcript).join(" ").trim();
      if (direct) spoken = transcript;
      else if (transcript) setDraft(previous => [previous.trimEnd(), transcript].filter(Boolean).join(" "));
    };
    session.onerror = (e) => setNotice(e.error === "not-allowed" ? "Microphone access was denied. Enable it in browser settings or type below." : "Dictation stopped (" + e.error + "). You can try again or type.");
    session.onend = () => {
      mic.current = null;
      setRecording(false);
      if (!direct || !spoken || !live.current) return;
      setSending(true);
      const handoff = voiceHandoff(spoken, roster.current);
      if (handoff) {
        setSending(false);
        if (handoff.agent) changeRoute([...route, handoff.agent.name]);
        const confirmation = handoff.agent ? "Speaking with " + handoff.agent.label + "." : handoff.error;
        setNotice(confirmation);
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(confirmation));
        return;
      }
      setNotice("Sending to " + label(target) + "…");
      post(spoken, target).then(() => {
        if (live.current) { onSent(); setNotice("Sent to " + label(target) + ". Tap to talk again."); }
      }).catch(err => {
        if (live.current) { setDraft(previous => [previous, spoken].filter(Boolean).join(" ")); setNotice("Voice turn saved in your draft."); onError(String(err)); }
      }).finally(() => { if (live.current) setSending(false); });
    };
    try { setNotice(""); session.start(); setRecording(true); }
    catch { mic.current = null; setNotice("Microphone unavailable. You can type your message below."); }
  }
  function endCall() {
    if (mic.current) {
      mic.current.onresult = mic.current.onerror = mic.current.onend = null;
      mic.current.abort();
      mic.current = null;
    }
    window.speechSynthesis?.cancel();
    setRecording(false);
    setInCall(false);
    setNotice("");
  }
  function changeRoute(next: string[]) {
    setVoiceChoice(next[next.length - 1]);
    if (!next[next.length - 1] && inCall) endCall();
    setNotice("");
    window.speechSynthesis?.cancel();
    setRoute(next);
  }
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || sending || recording) return;
    setSending(true);
    try { await post(draft.trim(), target); setDraft(""); onSent(); }
    catch (err) { onError(String(err)); }
    finally { setSending(false); }
  }

  return <form onSubmit={send} className="space-y-2 border-t bg-muted/30 p-3">
    {canUseModels && !inCall && <div className="flex flex-wrap items-center gap-2">
      <ModelParticipant room={room.room} onSaved={(profiles, picked) => { setModels(profiles); changeRoute([...route, picked.author]); }} />
      {assignedTasks.map(t => <Button key={t.id} type="button" size="sm" variant="outline" disabled={sending || recording} onClick={() => answerTask(t.id, t.owner)}>Send task to model · {t.title}</Button>)}
    </div>}
    {people.length > 0 && !inCall && <RoomAgentNames room={room.room} agents={people} />}
    <section aria-label="Agent voice session" className="rounded-lg border bg-card px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Phone className="size-4" />
        </span>
        <div className="min-w-32 flex-1">
          <p className="text-sm font-semibold">{inCall ? "Speaking with " + label(target) : "Talk to an agent"}</p>
          <p className="text-xs text-muted-foreground">{inCall
            ? recording ? "Microphone on" : busyTarget ? "Waiting for the agent to listen again" : "Ready for your turn"
            : voiceSupported ? available.length + " available in this room" : "Voice input is unavailable in this browser. Type a message below."}</p>
        </div>
        {voiceSupported && (people.length > 0 || voiceTarget) && <NativeSelect aria-label={inCall ? "Hand conversation to agent" : "Choose voice agent"}
          value={voiceTarget} disabled={recording || sending} className="h-8 w-auto max-w-full"
          onChange={e => inCall ? changeRoute([...route, e.target.value]) : setVoiceChoice(e.target.value)}>
          {!voiceTarget && <option value="">Choose an agent</option>}
          {voiceTarget && !people.some(a => a.name === voiceTarget) && <option value={voiceTarget}>{label(voiceTarget)} · unavailable</option>}
          {people.map(a => <option key={a.name} value={a.name} disabled={!a.listening && a.name !== voiceTarget}>
            {a.label}{inCall && a.name === callLead ? " · lead" : ""} · {a.status}
          </option>)}
        </NativeSelect>}
        {voiceSupported && (inCall ? <>
          <Button type="button" size="sm" disabled={sending || (!recording && !voiceListening)} onClick={() => dictate(true)}>
            {recording ? <Square /> : <Mic />}{recording ? "Finish & send" : "Tap to talk"}
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={endCall}><PhoneOff />End</Button>
        </> : <Button type="button" size="sm" disabled={loading || recording || sending || !voiceListening}
          onClick={startCall}>Start voice session</Button>)}
      </div>
      {voiceSupported && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {inCall && route.length > 1 && <Button type="button" variant="outline" size="sm" disabled={sending || recording}
          onClick={() => changeRoute(route.slice(0, -1))}><ArrowLeft />Back to {label(route[route.length - 2])}</Button>}
        {inCall && route.length > 2 && target !== callLead && route[route.length - 2] !== callLead &&
          <Button type="button" variant="ghost" size="sm" disabled={sending || recording}
            onClick={() => changeRoute([callLead])}>Return to lead · {label(callLead)}</Button>}
        <span>{inCall
          ? "Replies from " + label(target) + " play aloud. Say “switch to” followed by an agent’s name to hand over."
          : busyTarget ? "Waiting for " + label(voiceTarget) + " to listen. You can choose another listening agent."
          : !available.length ? "Open an agent in this project and ask it to run /crossthreads listen."
          : "Browser speech recognition may process audio online. Your transcript goes to the room."}</span>
      </div>}
    </section>
    {!inCall && <div className="flex flex-wrap items-center gap-2">
      <NativeSelect aria-label="Address next message to" value={target} disabled={sending || recording}
        className="h-8 w-auto max-w-full" onChange={e => changeRoute([...route, e.target.value])}>
        <option value="">Everyone in the room</option>
        {target && !people.some(a => a.name === target) && <option value={target}>{label(target)} · away</option>}
        {people.map(agent => <option key={agent.name} value={agent.name}>{agent.label} · {agent.status}</option>)}
      </NativeSelect>
      {route.length > 1 && <Button type="button" variant="ghost" size="sm" disabled={sending || recording}
        onClick={() => changeRoute(route.slice(0, -1))}><ArrowLeft />Back to {label(route[route.length - 2]) || "everyone"}</Button>}
      {"speechSynthesis" in window && <Button type="button" size="sm" variant={readAloud ? "secondary" : "ghost"}
        className="ml-auto" aria-pressed={readAloud} disabled={loading} onClick={() => {
          cursor.current = latestId;
          setReadAloud(!readAloud);
        }}><Volume2 />Read replies aloud</Button>}
    </div>}
    <div className="flex items-end gap-2">
      <Textarea value={draft} disabled={sending} onChange={e => setDraft(e.target.value)} rows={1}
        placeholder={target ? "Message " + label(target) + " in this room…" : "Message everyone…"} aria-label="Message"
        className="min-h-9 flex-1 resize-y" onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
        }} />
      {!inCall && Recognizer && <Button type="button" size="icon" variant="outline" disabled={sending}
        aria-label={recording ? "Finish dictation" : "Dictate a draft using browser speech recognition"}
        title={recording ? "Finish dictation" : "Dictate a draft"} aria-expanded={voiceOptions}
        onClick={() => recording || reviewedVoice.current ? dictate() : setVoiceOptions(!voiceOptions)}>{recording ? <Square /> : <Mic />}</Button>}
      <Button type="submit" disabled={!draft.trim() || sending || recording}><Send />Send</Button>
    </div>
    {voiceOptions && !recording && <div className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
      <span className="min-w-40 flex-1">Your browser may send audio to its speech service. Review the transcript before sending.</span>
      <Button type="button" size="sm" variant="secondary" disabled={sending}
        onClick={() => { reviewedVoice.current = true; setVoiceOptions(false); dictate(); }}><Mic />Start dictation</Button>
    </div>}
    <p role="status" className="empty:hidden text-xs text-muted-foreground">{notice || (recording ? "Listening… finish dictation to review your message." : "")}</p>
  </form>;
}
