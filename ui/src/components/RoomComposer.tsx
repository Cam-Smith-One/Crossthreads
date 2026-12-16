import * as React from "react";
import { ArrowLeft, ArrowUp, ChevronDown, Mic, MoreHorizontal, Phone, PhoneOff, Square, Users, Volume2 } from "lucide-react";
import { useGrokBot } from "./GrokBot";
import { createWorkspaceTask, assignGrokBot, getRoomProviders, sendProviderTurn, type RoomProvider, postToRoom, type RoomView, type RoomMessage } from "@/api";
import { ModelParticipant, PROVIDERS } from "./ModelParticipant";
import { contextText, taskRoomLink, type ConversationContext } from "@/lib/reviewConversation";
import { isVoiceReply } from "@/lib/roomVoice";
import { useProjectAgentName, spokenAgentText, voiceHandoff } from "@/lib/projectAgents";
import { RoomAgentNames } from "./RoomAgentNames";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import "./room-composer.css";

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

function readDrafts(key: string): { target: string; texts: Record<string, string> } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "null");
    if (saved && typeof saved.target === "string" && saved.texts && typeof saved.texts === "object")
      return { target: saved.target, texts: Object.fromEntries(Object.entries(saved.texts).filter((e): e is [string,string] => typeof e[1] === "string")) };
  } catch { /* Session storage is optional. */ }
  return { target: "", texts: {} };
}

export function RoomComposer({ context, defaultRecipient = "", canUseModels = false, requestedVoice = "", room, messages, loading, onSent, onError }: {
  context?: ConversationContext;
  defaultRecipient?: string;
  requestedVoice?: string;
  canUseModels?: boolean;
  room: RoomView;
  messages: RoomMessage[];
  loading: boolean;
  onSent: () => void;
  onError: (message: string) => void;
}) {
  const label = useProjectAgentName(room.room);
  const draftKey = context ? "ct-task-drafts:" + JSON.stringify([room.room, context.taskId, context.reviewKey || ""]) : "ct-room-drafts:" + room.room;
  const [initialDrafts] = React.useState(() => readDrafts(draftKey));
  const [route, setRoute] = React.useState([requestedVoice || (Object.keys(initialDrafts.texts).length ? initialDrafts.target : defaultRecipient)]);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const [panel, setPanel] = React.useState<"voice" | "options" | null>(requestedVoice ? "voice" : null);
  const panelId = React.useId();
  const voiceButton = React.useRef<HTMLButtonElement>(null);
  const optionsButton = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (!context?.reviewKey) return;
    const focus = () => input.current?.focus();
    focus();
    window.addEventListener("ct-review-focus", focus);
    return () => window.removeEventListener("ct-review-focus", focus);
  }, [context?.reviewKey]);
  const target = route[route.length - 1];
  const [voiceChoice, setVoiceChoice] = React.useState("");
  const [callLead, setCallLead] = React.useState("");
  const [drafts, setDrafts] = React.useState(initialDrafts.texts);
  const draft = Object.hasOwnProperty.call(drafts, target) ? drafts[target] : "";
  React.useLayoutEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = Math.min(field.scrollHeight + 2, 156) + "px";
  }, [draft, target]);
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
      if (Object.keys(drafts).length) sessionStorage.setItem(draftKey, JSON.stringify({ target, texts: drafts }));
      else sessionStorage.removeItem(draftKey);
    } catch { /* Keep drafts in memory if the browser cannot save them. */ }
  }, [draftKey, target, drafts]);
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
  const bot = useGrokBot(canUseModels);
  const readyModels = models.filter(m => m.ready && m.author);
  const people = room.agents.filter(a => !a.name.startsWith("provider/") && !a.name.startsWith("grok-bot/")).map(a => ({
    name: a.name, label: label(a.name), listening: a.listening, status: a.listening ? "listening" : "away",
  })).concat(readyModels.map(m => ({
    name: m.author, label: label(m.author, m.model), listening: true, status: PROVIDERS[m.id],
  })));
  if (bot?.ready && bot.author) people.push({name:bot.author, label:label(bot.author), listening:true, status:"relay routine"});
  const roster = React.useRef(people);
  roster.current = people;
  const available = people.filter(agent => agent.listening);
  const assignedTasks = (room.tasks ?? []).filter(t => (t.status === "todo" || t.status === "doing") && readyModels.some(m => m.author === t.owner));

  async function post(message: string, to: string, taskId?: string) {
    if (context?.review && !to) throw new Error("Choose a reviewer before sending.");
    const text = context && !taskId ? message + "\n\n" + contextText(context) : message;
    const limit = to.startsWith("provider/") ? 16 * 1024 : 32 * 1024;
    if (new TextEncoder().encode(text).length > limit) throw new Error("The message and attachment exceed this recipient’s size limit. Shorten the message or attach a smaller excerpt.");
    if (to.startsWith("grok-bot/")) {
      if (!bot?.ready || bot.author !== to) throw new Error("Choose the configured Grok Bot in this project.");
      if (Array.from(text).length > 8000) throw new Error("Shorten the bot task to 8,000 characters including its attachment.");
      const payload = JSON.stringify([room.room, to, text, context?.taskId]);
      if (pendingTurn.current.payload !== payload) pendingTurn.current = {payload, id:crypto.randomUUID()};
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload)));
      const key = "ct-bot-request:" + Array.from(digest, b => b.toString(16).padStart(2,"0")).join("");
      try {
        pendingTurn.current.id = sessionStorage.getItem(key) || pendingTurn.current.id;
        sessionStorage.setItem(key, pendingTurn.current.id);
      } catch { /* In-memory retries still reuse the same task. */ }
      const {task} = await createWorkspaceTask(room.room, Array.from(message).slice(0,100).join("").trim(), text, pendingTurn.current.id);
      const job = await assignGrokBot(room.room, task.id, {source_task_id:context?.taskId});
      try { sessionStorage.removeItem(key); } catch { /* Optional. */ }
      pendingTurn.current = {payload:"", id:""};
      const update = job.status === "failed" || job.status === "unconfirmed"
        ? job.message + " Open Grok Bot to retry."
        : "Task sent to " + label(to) + ". Its answer will appear here.";
      setNotice(update);
      return update;
    }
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
    if (requestedVoice) { setRoute([requestedVoice]); setPanel("voice"); }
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
      post(spoken, target).then(result => {
        if (live.current) { onSent(); setNotice(typeof result === "string" ? result : "Sent to " + label(target) + ". Tap to talk again."); }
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
    setPanel(null);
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
    if (!draft.trim() || sending || recording || (context?.review && !target)) return;
    setSending(true);
    try {
      await post(draft.trim(), target);
      setDraft("");
      onSent();
      if (live.current && document.activeElement === document.body) input.current?.focus();
    }
    catch (err) { onError(String(err)); }
    finally { setSending(false); }
  }

  return <form onSubmit={send} className="room-composer" onKeyDown={e => {
    if (e.key !== "Escape" || !panel || inCall || recording || e.defaultPrevented) return;
    setPanel(null);
    setVoiceOptions(false);
    (panel === "voice" ? voiceButton : optionsButton).current?.focus();
  }}>
    {context && <div className="rounded-lg border border-primary/25 bg-card px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold">{context.review ? "Review with " : "Task message to "}{target ? label(target) : "everyone"}</p>
        {context.review && <a className="text-muted-foreground underline" href={taskRoomLink(room.room,context.taskId)}>Remove attachment</a>}
      </div>
      <p className="mt-1 break-words text-muted-foreground">
        {context.taskTitle} · <code>{context.taskId}</code>
        {context.branch && <> · <code>{context.branch}</code></>}
        {context.commit && <> @ <code title={context.commit}>{context.commit.slice(0,12)}</code></>}
      </p>
      <details className="mt-2">
        <summary className="cursor-pointer text-foreground">{context.review?.comment ? "Attached review comment" : context.review?.diff ? "Attached diff excerpt" : "Included task context"}</summary>
        <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/50 p-2">{contextText(context)}</pre>
      </details>
      {context.review && target.startsWith("provider/") && <p className="mt-2 text-muted-foreground">Sending shares this attachment with the selected model provider.</p>}
    </div>}
    {(panel === "voice" || inCall) && <section id={panelId + "-voice"} aria-label="Agent voice session" className="room-composer-panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Phone className="size-4" />
        </span>
        <div className="min-w-32 flex-1">
          <p className="text-sm font-semibold">{inCall ? "Speaking with " + label(target) : "Talk to an agent"}</p>
          <p className="text-xs text-muted-foreground">{inCall
            ? recording ? "Microphone on" : busyTarget ? "Waiting for the agent to listen again" : "Ready for your turn"
            : voiceSupported ? available.length + " available in this project" : "Voice input is unavailable in this browser. Type a message below."}</p>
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
          : "Browser speech recognition may process audio online. Your transcript goes to the project conversation."}</span>
      </div>}
    </section>}
    {target.startsWith("grok-bot/") && <p className="text-xs text-muted-foreground">Sending creates a task and shares its text and included context with the bot’s relay.</p>}
    {panel === "options" && !inCall && <section id={panelId + "-options"} aria-label="Message options" className="room-composer-panel room-composer-options">
    {canUseModels && !inCall && !context?.review && <div className="flex flex-wrap items-center gap-2">
      <ModelParticipant room={room.room} onSaved={(profiles, picked) => { setModels(profiles); changeRoute([...route, picked.author]); }} />
      {assignedTasks.filter(t => !context || t.id === context.taskId).map(t => <Button key={t.id} type="button" size="sm" variant="outline" disabled={sending || recording} onClick={() => answerTask(t.id, t.owner)}>Send task to model · {t.title}</Button>)}
    </div>}
    {people.length > 0 && !inCall && <RoomAgentNames room={room.room} agents={people} />}
      {Recognizer && !recording && <Button type="button" size="sm" variant="ghost" disabled={sending}
        onClick={() => { if (reviewedVoice.current) dictate(); else setVoiceOptions(true); }}>
        <Mic />Dictate a draft
      </Button>}
      {"speechSynthesis" in window && <Button type="button" size="sm" variant={readAloud ? "secondary" : "ghost"}
        aria-pressed={readAloud} disabled={loading} onClick={() => {
          cursor.current = latestId; setReadAloud(!readAloud);
        }}><Volume2 />Read replies aloud</Button>}
      <p className="room-composer-keys"><kbd>Enter</kbd> send <span>·</span> <kbd>Shift + Enter</kbd> new line</p>
    </section>}
    <div className="room-composer-box">
      <Textarea ref={input} value={draft} readOnly={sending} onChange={e => setDraft(e.target.value)} rows={1}
        placeholder={target ? "Message " + label(target) + "…" : context?.review ? "Write a review question…" : "Message your team…"}
        aria-label="Message" className="room-composer-input" onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); }
        }} />
      <div className="room-composer-bar">
        {!inCall && <label className="room-composer-address" title={target ? "Send to " + label(target) : "Send to everyone in the project"}>
          <Users aria-hidden="true" />
          <span className="room-composer-recipient"><span>To</span> {target ? label(target) : context?.review ? "Choose reviewer" : "Team"}</span>
          <ChevronDown aria-hidden="true" />
          <NativeSelect aria-label="Address next message to" value={target} disabled={sending || recording}
            onChange={e => { changeRoute([...route, e.target.value]); input.current?.focus(); }}>
            {!context?.review ? <option value="">Everyone in the project</option> : !target && <option value="" disabled>Choose a reviewer</option>}
            {target && !people.some(agent => agent.name === target) && <option value={target}>{label(target)} · away</option>}
            {people.map(agent => <option key={agent.name} value={agent.name}>{agent.label} · {agent.status}</option>)}
          </NativeSelect>
        </label>}
        {!inCall && route.length > 1 && <Button type="button" variant="ghost" size="icon-sm" disabled={sending || recording}
          aria-label={"Back to " + (label(route[route.length - 2]) || "everyone")} title={"Back to " + (label(route[route.length - 2]) || "everyone")}
          onClick={() => changeRoute(route.slice(0, -1))}><ArrowLeft /></Button>}
        {!inCall && <Button ref={optionsButton} type="button" size="icon-sm" variant="ghost" aria-label="Message options" title="Message options"
          disabled={recording} aria-controls={panelId + "-options"} aria-expanded={panel === "options"}
          onClick={() => { setVoiceOptions(false); setPanel(panel === "options" ? null : "options"); }}><MoreHorizontal /></Button>}
        <span className="room-composer-spacer" />
        {!inCall && recording && <Button type="button" size="sm" variant="secondary" onClick={() => dictate()}><Square />Finish dictation</Button>}
        {!inCall && !recording && <Button ref={voiceButton} type="button" size="sm" variant="ghost" className="room-composer-call"
          aria-label="Voice call" title="Voice call" disabled={recording || sending} aria-controls={panelId + "-voice"} aria-expanded={panel === "voice"}
          onClick={() => { setVoiceOptions(false); setPanel(panel === "voice" ? null : "voice"); }}><Phone /><span>Voice</span></Button>}
        <Button type="submit" size="icon" className="room-composer-send" aria-label="Send message" title="Send message (Enter)"
          disabled={!draft.trim() || sending || recording || (Boolean(context?.review) && !target)}><ArrowUp /></Button>
      </div>
    </div>
    {voiceOptions && !recording && <div className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
      <span className="min-w-40 flex-1">Your browser may send audio to its speech service. Review the transcript before sending.</span>
      <Button type="button" size="sm" variant="secondary" disabled={sending}
        onClick={() => { reviewedVoice.current = true; setVoiceOptions(false); dictate(); }}><Mic />Start dictation</Button>
    </div>}
    <p role="status" className="empty:hidden text-xs text-muted-foreground">{notice || (recording ? "Listening… finish dictation to review your message." : "")}</p>
  </form>;
}
