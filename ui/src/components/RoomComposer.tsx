import * as React from "react";
import { ArrowLeft, Mic, Phone, PhoneOff, Send, Square, Volume2 } from "lucide-react";
import { postToRoom, type RoomView, type RoomMessage } from "@/api";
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

export function RoomComposer({ room, messages, loading, onSent, onError }: {
  room: RoomView;
  messages: RoomMessage[];
  loading: boolean;
  onSent: () => void;
  onError: (message: string) => void;
}) {
  const [route, setRoute] = React.useState([""]);
  const target = route[route.length - 1];
  const [draft, setDraft] = React.useState("");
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
      const addressedToPeer = message.to && room.agents.some(agent => agent.name === message.to);
      if (!message.human && (!target || message.author === target) && (!inCall || !addressedToPeer)) {
        window.speechSynthesis.speak(new SpeechSynthesisUtterance(message.author + ". " + message.text));
      }
    }
  }, [inCall, readAloud, loading, messages, room.room, room.agents, target, recording]);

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
      setNotice("Sending to " + target + "…");
      postToRoom(room.room, spoken, target).then(() => {
        if (live.current) { onSent(); setNotice("Sent to " + target + ". Tap to talk again."); }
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
    if (!next[next.length - 1] && inCall) endCall();
    setNotice("");
    window.speechSynthesis?.cancel();
    setRoute(next);
  }
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || sending || recording) return;
    setSending(true);
    try { await postToRoom(room.room, draft.trim(), target || undefined); setDraft(""); onSent(); }
    catch (err) { onError(String(err)); }
    finally { setSending(false); }
  }

  return <form onSubmit={send} className="space-y-2 border-t bg-muted/30 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <NativeSelect aria-label="Address next message to" value={target} disabled={sending || recording}
        className="h-8 w-auto max-w-full" onChange={e => changeRoute([...route, e.target.value])}>
        <option value="">Everyone in the room</option>
        {room.agents.map(agent => <option key={agent.name} value={agent.name}>{agent.name}{agent.listening ? " · listening" : ""}</option>)}
      </NativeSelect>
      {route.length > 1 && <Button type="button" variant="ghost" size="sm" disabled={sending || recording}
        onClick={() => changeRoute(route.slice(0, -1))}><ArrowLeft />Back to {route[route.length - 2] || "everyone"}</Button>}
      {!inCall && "speechSynthesis" in window && <Button type="button" size="sm" variant={readAloud ? "secondary" : "ghost"}
        className="ml-auto" aria-pressed={readAloud} disabled={loading} onClick={() => {
          cursor.current = latestId;
          setReadAloud(!readAloud);
        }}><Volume2 />Read replies aloud</Button>}
    </div>
    {Recognizer && "speechSynthesis" in window && target && <section aria-label="Voice conversation"
      className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2">
      <div className="min-w-36 flex-1">
        <p className="flex items-center gap-2 text-sm font-medium"><Phone className="size-4" />Voice with {target}</p>
        <p className="text-xs text-muted-foreground">{inCall
          ? recording ? "Listening. Finish your turn to send." : "Your spoken turns post to this room. Replies play aloud."
          : "Browser speech recognition may process audio online. Spoken turns are sent to the room."}</p>
      </div>
      {inCall ? <>
        <Button type="button" size="sm" disabled={sending} onClick={() => dictate(true)}>
          {recording ? <Square /> : <Mic />}{recording ? "Finish & send" : "Tap to talk"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={endCall}><PhoneOff />End</Button>
      </> : <Button type="button" size="sm" variant="outline" disabled={loading || recording || sending}
        onClick={() => { cursor.current = latestId; setReadAloud(false); setVoiceOptions(false); setNotice(""); setInCall(true); }}>Start voice session</Button>}
    </section>}
    <div className="flex items-end gap-2">
      <Textarea value={draft} disabled={sending} onChange={e => setDraft(e.target.value)} rows={1}
        placeholder={target ? "Message " + target + " in this room…" : "Message everyone…"} aria-label="Message"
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
