import { pocketVoiceFor } from "@/lib/pocketVoices";
import { AgentMark } from "@/components/AgentMark";
import * as React from "react";
import { ArrowLeft, ArrowUp, Bookmark, ChevronDown, Code2, Headphones, ListTodo, Mic, Paperclip, Pencil, Phone, PhoneOff, Settings2, Square, Target, Trash2, Users, Volume2, Workflow } from "lucide-react";
import { followFactoryTask } from "@/lib/followFactoryTask";
import { dismissFactoryCall, endFactoryCall, factoryCallSnapshot, startFactoryCall, subscribeFactoryCall } from "@/lib/factoryCall";
import { workerConsultationOpen, consultationAction } from "@/lib/factoryConversation";
import { FactoryFields, useFactoryRun } from "./FactoryBrief";
import { PromptBox, PromptBoxActionsMenu } from "./PromptBox";
import { appendTranscript, autoGrowTextarea, isModifierSubmitKeyEvent, isNonImeKey } from "@/lib/bbComposer";
import { useGrokBot } from "./GrokBot";
import { captureLocalSpeech, localSpeechSeconds } from "@/lib/localSpeech";
import { factoryVoiceTurn, type FactoryRunSummary, factoryRuns, openProjectBrowser, localSpeechStatus, transcribeLocalSpeech, createWorkspaceTask, assignGrokBot, getRoomProviders, sendProviderTurn, type RoomProvider, postToRoom, type RoomView, type RoomMessage } from "@/api";
import { ModelParticipant, PROVIDERS } from "./ModelParticipant";
import { contextText, taskRoomLink, type ConversationContext } from "@/lib/reviewConversation";
import { useSpeechOutput } from "./useSpeechOutput";
import { chooseVoiceTarget, handoffRoute, isVoiceReply, returnVoiceTarget } from "@/lib/roomVoice";
import { useProjectAgentName, spokenAgentText, voiceHandoff } from "@/lib/projectAgents";
import { ProjectCrew } from "./ProjectCrew";
import { RoomAgentNames } from "./RoomAgentNames";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import "./room-composer.css";

interface Recognition {
  lang: string;
  onstart?: (()=>void)|null;
  interimResults?: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & {isFinal?:boolean}> }) => void) | null;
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

export function RoomComposer({ taskRun, factoryStart=false, factoryMic=false, context, defaultRecipient = "", canUseModels = false, requestedVoice = "", room, messages, loading, onSent, onError, onFactoryTaskReady }: {
  taskRun?:FactoryRunSummary;
  factoryStart?: boolean;
  factoryMic?: boolean;
  context?: ConversationContext;
  defaultRecipient?: string;
  requestedVoice?: string;
  canUseModels?: boolean;
  room: RoomView;
  messages: RoomMessage[];
  loading: boolean;
  onSent: () => void;
  onFactoryTaskReady?: (task: string) => Promise<boolean>;
  onError: (message: string) => void;
}) {
  const label = useProjectAgentName(room.room);
  const [mode,setMode] = React.useState<"chat"|"factory">(factoryMic || factoryStart ? "factory" : "chat");
  const factoryMode = mode === "factory" && canUseModels;
  const [consultId,setConsultId]=React.useState("");
  const [returnSent,setReturnSent]=React.useState("");
  const consultation=Boolean(consultId) && !factoryMode;
  const [speechActors,setSpeechActors]=React.useState<string[]>([]);
  const consultRequest=React.useRef<{payload:string;id:string}|null>(null);
  const consultOpen=workerConsultationOpen(taskRun) && taskRun?.id!==returnSent;
  const workerName=taskRun?.record && label(taskRun.record.worker);
  const leadName=taskRun?.record && label(taskRun.record.lead);
  const factory = useFactoryRun(room.room,factoryMode);
  const call=React.useSyncExternalStore(subscribeFactoryCall,factoryCallSnapshot);
  const [mention,setMention] = React.useState<{from:number;to:number;query:string}|null>(null);
  const [choice,setChoice] = React.useState(0);
  const [factoryError,setFactoryError] = React.useState("");
  const [interim,setInterim] = React.useState("");
  const attachmentInput = React.useRef<HTMLInputElement>(null);
  const submitLock = React.useRef(false);
  const draftKey = factoryMic || factoryStart ? "ct-factory-drafts:"+room.room : context ? "ct-task-drafts:" + JSON.stringify([room.room, context.taskId, context.reviewKey || ""]) : "ct-room-drafts:" + room.room;
  const [initialDrafts] = React.useState(() => readDrafts(draftKey));
  const [route, setRoute] = React.useState([requestedVoice || (Object.keys(initialDrafts.texts).length ? initialDrafts.target : defaultRecipient)]);
  const input = React.useRef<HTMLTextAreaElement>(null);
  const [panel, setPanel] = React.useState<"voice" | "options" | "context" | null>(requestedVoice ? "voice" : null);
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
    const resize=()=>autoGrowTextarea(field,42,Math.min(210,window.innerHeight*.25));
    resize();
    let width=field.clientWidth;
    const observer=new ResizeObserver(()=>{
      if(field.clientWidth!==width){width=field.clientWidth;resize();}
    });
    observer.observe(field);
    return ()=>observer.disconnect();
  }, [draft, target]);
  function setDraft(update: React.SetStateAction<string>) {
    if(factoryMode)factory.setAllowed(false);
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
  type Parked = {text:string;to:string;mode:"chat"|"factory"};
  const [parked,setParked] = React.useState<Parked|null>(()=>{try{const r=JSON.parse(sessionStorage.getItem(draftKey+":parked")||"null");return r && typeof r.text==="string" && typeof r.to==="string" && ["chat","factory"].includes(r.mode) ? r : null;}catch{return null;}});
  function park(next:Parked|null) {setParked(next);try{if(next)sessionStorage.setItem(draftKey+":parked",JSON.stringify(next));else sessionStorage.removeItem(draftKey+":parked");}catch{/* Optional. */}}
  const [sending, setSending] = React.useState(false);
  const [recording, setRecording] = React.useState(false);
  const [readAloud, setReadAloud] = React.useState(false);
  const [callTurn,setCallTurn]=React.useState<"ready"|"waiting"|"playing"|"paused">("ready");
  const playbackGeneration=React.useRef(0);
  const [inCall, setInCall] = React.useState(false);
  const live = React.useRef(true);
  const latestId = messages.reduce((id, m) => m.room === room.room ? Math.max(id, m.id) : id, 0);
  const reviewedVoice = React.useRef<"local"|"browser"|null>(null);
  const [localAvailable,setLocalAvailable]=React.useState(false);
  const [openingBrowser,setOpeningBrowser]=React.useState(false);
  const [probingSpeech,setProbingSpeech]=React.useState(canUseModels);
  const [speechCheck,setSpeechCheck]=React.useState(0);
  const [probeFailed,setProbeFailed]=React.useState(false);
  const [service,setService]=React.useState<"local"|"browser"|null>(null);
  const [localPhase,setLocalPhase]=React.useState<"requesting"|"recording"|"transcribing"|null>(null);
  const localCapture=React.useRef<{controller:AbortController;stop?:()=>void}|null>(null);
  React.useEffect(()=>{
    let active=true;
    if(!canUseModels || !navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode==="undefined") {
      setLocalAvailable(false);setProbingSpeech(false);return;
    }
    setProbeFailed(false);setProbingSpeech(true);
    localSpeechStatus().then(r=>{if(active)setLocalAvailable(r.available===true);})
      .catch(()=>{if(active){setLocalAvailable(false);setProbeFailed(true);}})
      .finally(()=>{if(active)setProbingSpeech(false);});
    return ()=>{active=false;};
  },[canUseModels,speechCheck]);
  const [voiceOptions, setVoiceOptions] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const output=useSpeechOutput(canUseModels,voiceOptions || panel==="voice" || panel==="options" || factoryMode,setNotice);
  const follow = React.useRef<AbortController>();
  React.useEffect(() => {
    const cancel = () => follow.current?.abort();
    window.addEventListener("hashchange", cancel);
    return () => { cancel(); window.removeEventListener("hashchange", cancel); };
  }, []);
  const mic = React.useRef<Recognition | null>(null);
  const speechStartTimer=React.useRef<number>();
  const cursor = React.useRef(0);
  const speech = window as SpeechWindow;
  const Recognizer = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;

  const engine = service==="browser" && Recognizer ? "browser" : localAvailable && canUseModels ? "local" : "browser";
  const canDictate = !probingSpeech && (engine==="local" || !!Recognizer);
  const voiceSupported = canDictate && output.canSpeak;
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
    name: a.name, label: label(a.name), listening: a.listening, status: a.listening ? "listening" : "not listening now",
  })).concat(readyModels.map(m => ({
    name: m.author, label: label(m.author, m.model), listening: true, status: PROVIDERS[m.id],
  })));
  if (bot?.ready && bot.author) people.push({name:bot.author, label:label(bot.author), listening:true, status:"relay routine"});
  const roster = React.useRef(people);
  roster.current = people;
  const available = people.filter(agent => agent.listening);
  const assignedTasks = (room.tasks ?? []).filter(t => (t.status === "todo" || t.status === "doing") && readyModels.some(m => m.author === t.owner));

  async function sendConsultation(action:"ask"|"return",text:string) {
    if(!canUseModels || !context || !taskRun || (consultId && consultId!==taskRun.id) || taskRun.task!==context.taskId || !workerConsultationOpen(taskRun) || taskRun.id===returnSent)
      throw new Error("The worker consultation is closed. Your draft is saved here.");
    if(new TextEncoder().encode(text).length>4000)throw new Error("Shorten this turn to 4,000 UTF-8 bytes.");
    const payload=JSON.stringify([action,text]);
    const key="ct-consult-turn:"+taskRun.id;
    if(!consultRequest.current)try{consultRequest.current=JSON.parse(sessionStorage.getItem(key) || "null");}catch{/* Optional storage. */}
    if(consultRequest.current?.payload!==payload)consultRequest.current={payload,id:crypto.randomUUID()};
    try{sessionStorage.setItem(key,JSON.stringify(consultRequest.current));}catch{/* Keep the retry in memory. */}
    const receipt=await factoryVoiceTurn(room.room,taskRun.id,context.taskId,action,text,consultRequest.current.id);
    if(receipt.id!==taskRun.id)throw new Error("The consultation receipt did not match this run.");
    consultRequest.current=null;
    try{sessionStorage.removeItem(key);}catch{/* Optional storage. */}
    if(action==="return")setReturnSent(taskRun.id);
    setNotice(action==="return" ? "Return requested. Waiting for "+leadName+" in this task." : "Question sent to "+workerName+". The answer will appear in this task.");
  }
  async function returnToFactoryLead() {
    if(submitLock.current || recording)return;
    submitLock.current=true;setSending(true);
    try{await sendConsultation("return",consultation ? draft.trim() : "");if(consultation)setDraft("");onSent();}
    catch(error){onError(String(error));}
    finally{submitLock.current=false;setSending(false);}
  }
  async function post(message: string, to: string, taskId?: string) {
    if(canUseModels && !context?.review && !taskId && taskRun?.voice_handoff && to===taskRun.record?.worker){
      await sendConsultation("ask",message);
      return "Question sent to "+workerName+". The answer will appear in this task.";
    }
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
    if (!to.startsWith("provider/")) return postToRoom(room.room, text, to || undefined, context?.taskId || taskId);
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
  const voiceTarget = inCall ? target : chooseVoiceTarget(people,voiceChoice || requestedVoice,target,recentRecipient || undefined);
  const previousParticipants=people.filter(agent=>!agent.listening);
  React.useEffect(() => {
    setVoiceChoice("");
    if (requestedVoice) { setRoute([requestedVoice]); setPanel("voice"); }
  }, [requestedVoice]);
  const voiceName=(agent:typeof people[number])=>people.some(other=>other.name!==agent.name && other.label.toLocaleLowerCase()===agent.label.toLocaleLowerCase()) ? agent.label+" ("+agent.name+")" : agent.label;
  const voiceListening = available.some(agent => agent.name === voiceTarget);
  const busyTarget = voiceTarget && !voiceListening;

  function startCall() {
    if (!voiceSupported || !voiceListening) return;
    output.stop();
    cursor.current = latestId;
    setReadAloud(false);
    setVoiceOptions(false);
    reviewedVoice.current=engine;
    setCallLead(voiceTarget);
    setRoute([voiceTarget]);
    setNotice("");
    setCallTurn("ready");
    setInCall(true);
  }
  const beginTurn=React.useRef(()=>{});
  beginTurn.current=()=>dictate(true);
  React.useEffect(()=>{
    if(inCall && voiceSupported && callTurn==="ready" && voiceListening && !recording && !sending && !document.hidden)
      beginTurn.current();
  },[inCall,voiceSupported,callTurn,voiceListening,recording,sending,target]);
  React.useEffect(()=>{
    if(!inCall)return;
    const hide=()=>{if(document.hidden)endCall();};
    document.addEventListener("visibilitychange",hide);
    return ()=>document.removeEventListener("visibilitychange",hide);
  },[inCall]);
  const voiceBusy = recording || inCall;
  React.useEffect(() => {
    if (!voiceBusy) return;
    window.dispatchEvent(new CustomEvent("ct-voice-busy", { detail: true }));
    return () => { window.dispatchEvent(new CustomEvent("ct-voice-busy", { detail: false })); };
  }, [voiceBusy]);
  React.useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;window.clearTimeout(speechStartTimer.current);
      localCapture.current?.controller.abort();localCapture.current=null;
      if (mic.current) {
        mic.current.onresult = mic.current.onerror = mic.current.onend = null;
        mic.current.abort();
      }
    };
  }, []);
  React.useEffect(() => {
    if (readAloud || inCall) return output.stop;
  }, [readAloud,inCall,output.stop]);
  React.useEffect(() => {
    if (call.active || (!readAloud && !inCall) || loading || recording) return;
    for (const message of messages) {
      if (message.room !== room.room || message.id <= cursor.current) continue;
      cursor.current = message.id;
      const audible = speechActors.length && readAloud ? speechActors.some(alias=>isVoiceReply(message,alias,messages)) : inCall ? isVoiceReply(message, target, messages) : !message.human && (!target || message.author === target);
      if (audible) {
        const sender = message.device ? message.author + "@" + message.device : message.author;
        const role = (["lead","worker","reviewer"] as const).find(role => taskRun?.record?.[role] === sender);
        const playback=output.speak(label(sender) + ". " + spokenAgentText(message.text,label), false, pocketVoiceFor(room.room,sender,role,label(sender)));
        if(inCall)resumeAfterPlayback(playback);
      }
    }
  }, [taskRun?.record,call.active,output.speak,speechActors,inCall, readAloud, loading, messages, room.room, room.agents, target, recording, label]);

  function speechFailure(reason:string) {
    if(inCall)setCallTurn("paused");
    reviewedVoice.current=null;
    setVoiceOptions(true);
    const denied=["not-allowed","service-not-allowed","NotAllowedError","SecurityError"].includes(reason);
    setNotice(denied ? (/Mac/i.test(navigator.platform) ? "Allow microphone access in System Settings → Privacy & Security → Microphone for Crossthreads or your browser. In a browser, also allow this site to use the microphone." : "Allow microphone access in your device settings and this site’s permissions, then try again.") :
      ["audio-capture","NotFoundError","NotReadableError"].includes(reason) ? "Connect or select an input microphone in your sound settings, then try again." : reason);
  }
  function applyTranscript(spoken:string,direct:boolean) {
      if (!spoken || !live.current) return;
      if (!direct || factoryMode) { setDraft(previous => appendTranscript(previous, spoken)); return; }
      const back=returnVoiceTarget(spoken,route);
      if(back!==null){switchVoiceAgent(back);return;}
      const handoff=voiceHandoff(spoken,roster.current);
      if(handoff){
        if(handoff.agent)switchVoiceAgent(handoff.agent.name);
        else announceVoice(handoff.error);
        return;
      }
      if(!roster.current.some(agent=>agent.name===target && agent.listening)){
        setDraft(previous=>appendTranscript(previous,spoken));
        setNotice(label(target)+" is not listening right now. Your turn is saved in the draft.");
        return;
      }
      setCallTurn("waiting");
      setSending(true);
      setNotice("Sending to " + label(target) + "…");
      post(spoken, target).then(result => {
        if (live.current) { onSent(); setNotice(typeof result === "string" ? result : "Sent to " + label(target) + ". Waiting for a reply."); }
      }).catch(err => {
        if (live.current) { setDraft(previous => [previous, spoken].filter(Boolean).join(" ")); setCallTurn("paused");setNotice("Voice turn saved in your draft."); onError(String(err)); }
      }).finally(() => { if (live.current) setSending(false); });
  }
  function discardLocal() {
    localCapture.current?.controller.abort();
    localCapture.current=null;setRecording(false);setLocalPhase(null);setInterim("");setNotice("Recording discarded.");
  }
  async function dictateLocally(direct:boolean) {
    if(localCapture.current){localCapture.current.stop?.();return;}
    const controller=new AbortController();
    const capture:{controller:AbortController;stop?:()=>void}={controller};
    localCapture.current=capture;setRecording(true);setLocalPhase("requesting");setInterim("");setNotice("");
    try {
      const wav=await captureLocalSpeech(controller.signal,stop=>{capture.stop=stop;setLocalPhase("recording");},{endOnSilence:direct});
      if(controller.signal.aborted)return;
      capture.stop=undefined;setLocalPhase("transcribing");
      const result=await transcribeLocalSpeech(wav,controller.signal);
      if(controller.signal.aborted || !live.current)return;
      if(!result.text?.trim())throw new Error("No words were recognized. Try again or type your brief.");
      applyTranscript(result.text.trim(),direct);
    } catch(e) {
      if(!controller.signal.aborted && live.current)speechFailure(e instanceof DOMException ? e.name : "Local dictation: "+String(e).replace(/^Error:\s*/,""));
    } finally {
      if(localCapture.current===capture){localCapture.current=null;setLocalPhase(null);setRecording(false);}
    }
  }
  function dictate(direct = false) {
    if (mic.current) { mic.current.stop(); return; }
    if (!canDictate) return;
    if (engine==="local"){output.stop();void dictateLocally(direct);return;}
    if (!Recognizer) return;
    output.stop();
    const session = new Recognizer();
    mic.current = session;
    session.lang = navigator.language;
    session.interimResults = true;
    setInterim("");
    let spoken = "";
    let failed = false;
    session.onstart=()=>window.clearTimeout(speechStartTimer.current);
    speechStartTimer.current=window.setTimeout(()=>{
      if(mic.current!==session)return;
      mic.current=null;session.onend=session.onerror=session.onresult=null;session.abort();setRecording(false);setInterim("");
      speechFailure("The browser did not start the microphone. Allow microphone access or open this project in your system browser.");
    },12000);
    session.onresult = (e) => {
      window.clearTimeout(speechStartTimer.current);
      const transcript = Array.from(e.results, result => result[0].transcript).join(" ").trim();
      spoken = transcript;
      setInterim(transcript);
    };
    session.onerror = e=>{failed=true;spoken="";setInterim("");speechFailure(e.error==="network" ? "The browser speech service could not connect. Check the speech service below or type your message." : e.error);};
    session.onend = () => {
      window.clearTimeout(speechStartTimer.current);
      mic.current = null;
      setRecording(false);
      setInterim("");
      if(!spoken && !failed)speechFailure("No words were recognized. Check your input microphone and try again.");
      applyTranscript(spoken,direct);
    };
    try { setNotice(""); session.start(); setRecording(true); }
    catch(e) { window.clearTimeout(speechStartTimer.current);mic.current=null;setRecording(false);speechFailure(e instanceof DOMException ? e.name : "The browser could not start speech recognition. Check microphone access and try again."); }
  }
  function resumeAfterPlayback(playback:Promise<void>|void) {
    const generation=++playbackGeneration.current;
    setCallTurn("playing");
    Promise.resolve(playback).then(()=>{
      if(live.current && generation===playbackGeneration.current)setCallTurn("ready");
    });
  }
  function stopCallCapture() {
    if(localCapture.current)discardLocal();
    if (mic.current) {
      mic.current.onresult = mic.current.onerror = mic.current.onend = null;
      mic.current.abort();
      mic.current = null;
    }
    window.clearTimeout(speechStartTimer.current);
    setRecording(false);
    setInterim("");
  }
  function endCall() {
    ++playbackGeneration.current;
    stopCallCapture();
    output.stop();
    setInCall(false);
    setPanel(null);
    setNotice("");
  }
  function announceVoice(message:string) {
    setNotice(message);
    output.stop();
    resumeAfterPlayback(output.speak(message));
  }
  function switchVoiceAgent(next:string) {
    const agent=roster.current.find(agent=>agent.name===next);
    if(!agent?.listening){announceVoice(label(next)+" is not listening right now. Choose a listening agent.");return;}
    if(next===target){announceVoice("Already speaking with "+agent.label+".");return;}
    stopCallCapture();
    changeRoute(handoffRoute(route,next));
    announceVoice("Speaking with "+agent.label+".");
  }
  function changeRoute(next: string[]) {
    setVoiceChoice(inCall ? next[next.length-1] : "");
    if (!next[next.length - 1] && inCall) endCall();
    setNotice("");
    output.stop();
    setRoute(next);
  }
  const mentions = mention ? people.filter(a=>[a.name,a.label].some(n=>n.toLowerCase().includes(mention.query.toLowerCase()))).slice(0,8) : [];
  function pickAgent(name:string) {
    if (!mention) return;
    const text = draft.slice(0,mention.from) + draft.slice(mention.to);
    setMention(null);
    setDrafts(old=>{
      const next={...old};
      if (name!==target) delete next[target];
      const combined=[name!==target ? old[name] : "",text.trimStart()].filter(Boolean).join("\n");
      if(combined) next[name]=combined; else delete next[name];
      return next;
    });
    changeRoute([...route,name]); input.current?.focus();
  }
  function changeMode(next:"chat"|"factory") {
    if (next === "chat" && (factoryStart || factoryMic)) {
      window.location.hash = "/rooms/" + encodeURIComponent(room.room);
    }
    if (inCall) endCall();
    setMode(next);setPanel(null);setVoiceOptions(false);setMention(null);setNotice("");setFactoryError("");factory.setAllowed(false);input.current?.focus();
  }
  async function attach(files: FileList|null) {
    const file=files?.[0];
    if (!file) return;
    try {
      if(file.size>10000) throw new Error("Attach a text file under 10 KB, or paste a smaller excerpt.");
      const text=await file.text();
      if(/[\u0000-\u0008\u000e-\u001a\ufffd]/.test(text)) throw new Error("Choose a plain-text file.");
      setDraft(old=>[old.trimEnd(),"File: "+file.name+"\n"+text].filter(Boolean).join("\n\n"));input.current?.focus();
    } catch(e) {onError(String(e));}
    finally{if(attachmentInput.current)attachmentInput.current.value="";}
  }
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || sending || submitLock.current || recording || (!factoryMode && context?.review && !target) || (factoryMode && (!factory.allowed || factory.issue))) return;
    submitLock.current=true;
    setSending(true);
    try {
      if (factoryMode) {
        follow.current?.abort();
        const pending = new AbortController();
        follow.current = pending;
        const origin = window.location.href;
        const canFollow = () => !pending.signal.aborted && window.location.href === origin;
        const id = await factory.submit(draft);
        if (!canFollow()) return;
        setNotice("Factory run started. Waiting for its task discussion…");
        followFactoryTask(id, pending.signal, () => factoryRuns(room.room, undefined, id, pending.signal), async task => {
          if (onFactoryTaskReady && !await onFactoryTaskReady(task)) return false;
          if (!canFollow()) return true;
          if (document.querySelector('dialog[open], [role="dialog"][data-state="open"]')) return false;
          window.location.hash = taskRoomLink(room.room, task);
          return true;
        }, () => setNotice("Factory run finished or stopped before assigning a task."));
        setFactoryError("");setMode("chat");
      } else if(consultation){await sendConsultation(consultationAction(draft),draft.trim());}
      else await post(draft.trim(), target);
      setDraft("");
      onSent();
      if (live.current && document.activeElement === document.body) input.current?.focus();
    }
    catch (err) { if(factoryMode)setFactoryError(String(err).replace(/^Error:\s*/,""));else onError(String(err)); }
    finally { submitLock.current=false;setSending(false); }
  }

  async function openSpeechBrowser() {
    if(openingBrowser)return;
    setOpeningBrowser(true);
    if(localCapture.current)discardLocal();
    if(mic.current){window.clearTimeout(speechStartTimer.current);mic.current.onend=mic.current.onresult=mic.current.onerror=null;mic.current.abort();mic.current=null;setRecording(false);setInterim("");}
    try {
      await openProjectBrowser(room.room,factoryMode ? undefined : context?.taskId,factoryMode || consultation ? undefined : (inCall ? target : requestedVoice || target) || undefined,factoryMode);
      setNotice(consultation ? "Opened this task in your browser. Select Ask "+workerName+" to continue there. Your draft stays here." : factoryMode ? "Opened the factory composer in your browser. Select Start hands-free call there. Your current draft stays here." : "Opened this project in your system browser. Allow microphone access there. Your current draft stays here.");
    } catch(e) {setNotice(String(e).replace(/^Error:\s*/,""));}
    finally {setOpeningBrowser(false);}
  }
  const browserLink=canUseModels && <Button type="button" size="sm" variant="outline" disabled={openingBrowser} onClick={openSpeechBrowser}>{openingBrowser?"Opening browser…":"Open in system browser"}</Button>;
  const serviceChoice = localAvailable && !!Recognizer && <label className="inline-flex items-center gap-1.5 text-xs">Speech service
    <NativeSelect className="h-7 w-auto" aria-label="Speech service" value={engine} disabled={recording || inCall}
      onChange={e=>{setService(e.target.value as "local"|"browser");reviewedVoice.current=null;}}>
      <option value="local">On this Mac</option><option value="browser">Browser speech service</option>
    </NativeSelect></label>;
  const outputControl=<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
    <label className="inline-flex items-center gap-1.5">Voice output
      <NativeSelect aria-label="Voice output" className="h-7 w-auto" disabled={recording} value={output.engine}
        onChange={e=>output.choose(e.target.value==="pocket"?"pocket":"system")}>
        {canUseModels && <option value="pocket" disabled={output.status!=="ready"}>Pocket TTS · {output.status==="ready"?"on this computer":output.status==="checking"?"checking…":"unavailable"}</option>}
        <option value="system" disabled={!("speechSynthesis" in window)}>System voice</option>
      </NativeSelect></label>
    <Button size="sm" type="button" variant="ghost" disabled={recording || !output.canSpeak} onClick={()=>{
      if(output.previewing)output.stop();else output.speak("This is how your project replies will sound.",true);
    }}><Volume2/>{output.previewing?"Stop preview":"Preview voice"}</Button>
    {canUseModels && output.status==="checking" && <span role="status">Checking Pocket TTS…</span>}
    {canUseModels && output.status==="unavailable" && <span>{/Mac/i.test(navigator.platform) && <>Run <code>scripts/Start local voice.command</code>, then </>}<button type="button" className="underline" onClick={output.refresh}>Check local voice</button></span>}
  </div>;
  const speechNotice=engine==="local" ? "On-device dictation uses this Mac’s speech model. Record up to "+localSpeechSeconds+" seconds." : "Your browser may send audio to its speech service.";
  const phaseLabel=localPhase==="requesting" ? "Waiting for microphone permission…" : localPhase==="transcribing" ? "Transcribing on this Mac…" : localPhase==="recording" ? "Recording on this Mac · up to 40 seconds" : "Listening…";
  const callHere=call.room===room.room && (!call.task || !context || call.task===context.taskId);
  if(call.active && callHere)return <section aria-label="Hands-free factory call" className="room-composer space-y-2">
    <div className="flex items-center gap-2"><Phone size={16}/><strong>Hands-free factory call</strong>
      <Button autoFocus type="button" className="ml-auto" variant="outline" size="sm" onClick={endFactoryCall}><PhoneOff/>End call</Button></div>
    <p role="status" className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm">{call.status}</p>
    <small className="text-muted-foreground">{call.mic?"Microphone on":"Microphone off"}</small>
  </section>;
  return <form onSubmit={send} className="room-composer" onKeyDown={e => {
    if (e.key !== "Escape" || !panel || inCall || recording || e.defaultPrevented) return;
    setPanel(null);
    setVoiceOptions(false);
    (panel === "voice" ? voiceButton : optionsButton).current?.focus();
  }}>
    {canUseModels && !context?.review && !factoryMode && !inCall && (taskRun?.voice_handoff || consultation) && <section className="room-composer-panel space-y-1" aria-label="Factory worker consultation">
      <strong className="text-sm"><AgentMark tech="codex"/> {workerName || "Worker"} consultation</strong>
      <p className="text-xs text-muted-foreground">{consultOpen ? "Review is paused. Ask about this implementation until "+new Date(taskRun!.voice_until!*1000).toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"})+" or return to "+leadName+" now." :
        taskRun?.voice_phase==="returning" || (taskRun?.voice_phase==="worker" && returnSent===taskRun.id) ? "Returning the conversation to "+leadName+"." :
        taskRun?.status==="running" && (!taskRun.voice_phase || taskRun.voice_phase==="waiting_worker") ? "The worker is implementing the brief. Questions open here before review." :
        taskRun ? "The worker consultation has closed. Follow the task conversation for the lead’s response and review." : "Checking consultation availability…"}</p>
      <div className="flex flex-wrap gap-1.5">
        {consultOpen && !consultation && <Button type="button" size="sm" disabled={sending || recording} onClick={()=>{setConsultId(taskRun!.id);changeRoute([taskRun!.record!.worker]);setPanel(null);setMention(null);input.current?.focus();}}>Ask {workerName}</Button>}
        {consultOpen && <Button type="button" size="sm" variant="outline" disabled={sending || recording} onClick={returnToFactoryLead}><ArrowLeft/>{consultation && draft.trim() ? "Send note and return to " : "Return to "}{leadName}</Button>}
        {consultation && !!taskRun?.record && output.canSpeak && <Button type="button" size="sm" variant="ghost" aria-pressed={readAloud} onClick={()=>{cursor.current=latestId;setSpeechActors([taskRun.record!.worker,taskRun.record!.lead]);setReadAloud(!readAloud);}}><Volume2/>Read replies aloud</Button>}
        {consultation && <Button type="button" size="sm" variant="ghost" disabled={sending || recording} onClick={()=>{setConsultId("");setSpeechActors([]);setReadAloud(false);changeRoute([""]);}}>Project chat</Button>}
      </div>
    </section>}
    {context?.review && !factoryMode && <div className="room-review-attachment">
      <details>
        <summary><Paperclip size={13}/> {context.review.comment ? "Review comment attached" : context.review.diff ? "Diff excerpt attached" : "Review context attached"}</summary>
        <pre>{contextText(context)}</pre>
      </details>
      <a href={taskRoomLink(room.room,context.taskId)}>Remove attachment</a>
      {target.startsWith("provider/") && <p>Sending shares this attachment with the selected model provider.</p>}
    </div>}
    {(panel === "voice" || inCall) && <section id={panelId + "-voice"} aria-label="Agent voice session" className="room-composer-panel">
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Phone className="size-4" />
        </span>
        <div className="min-w-32 flex-1">
          <p className="text-sm font-semibold">{inCall && <AgentMark agent={target}/>} {inCall ? "Speaking with " + label(target) : "Call your project crew"}</p>
          <p className="text-xs text-muted-foreground">{inCall
            ? recording ? "Microphone on" : callTurn==="playing" ? "Playing reply" : callTurn==="waiting" ? "Waiting for a reply" : callTurn==="paused" ? "Microphone paused" : busyTarget ? "Waiting for the agent to listen again" : "Ready for your turn"
            : voiceSupported ? (available.length ? available.length+" ready to call" : "No project crew members are listening.") : (probingSpeech || output.status==="checking") ? "Checking speech availability…" : !canDictate ? "Voice input is unavailable in this browser. Type a message below." : "Choose an available voice output to start the call."}</p>
        </div>
        {voiceSupported && (available.length > 0 || voiceTarget) && <NativeSelect aria-label={inCall ? "Hand conversation to agent" : "Choose voice agent"}
          value={voiceTarget} disabled={sending || (!inCall && recording)} className="h-8 w-auto max-w-full"
          onChange={e => inCall ? switchVoiceAgent(e.target.value) : setVoiceChoice(e.target.value)}>
          {!voiceTarget && <option value="">Choose an agent</option>}
          {voiceTarget && !voiceListening && <option value={voiceTarget} disabled>{label(voiceTarget)} · not listening now</option>}
          {available.map(a => <option key={a.name} value={a.name}>
            {voiceName(a)}{inCall && a.name === callLead ? " · lead" : ""} · {a.status}
          </option>)}
        </NativeSelect>}
        {(inCall ? <>
          {callTurn==="paused" && <Button type="button" size="sm" disabled={recording || sending || !voiceListening} onClick={()=>setCallTurn("ready")}><Mic/>Resume microphone</Button>}
          <Button type="button" size="sm" variant="outline" onClick={endCall}><PhoneOff />End</Button>
        </> : voiceSupported && (available.length>0 || voiceTarget) && <Button type="button" size="sm" disabled={loading || recording || sending || !voiceListening}
          onClick={startCall}>Start hands-free discussion</Button>)}
      </div>
      {voiceSupported && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {inCall && available.filter(a=>a.name!==target && a.name!==callLead).slice(0,3).map(a=><Button key={a.name} type="button" size="sm" variant="outline" disabled={sending}
          aria-label={"Talk to "+voiceName(a)} onClick={()=>switchVoiceAgent(a.name)}><AgentMark agent={a.name}/>Talk to {voiceName(a)}</Button>)}
        {inCall && route.length>2 && <Button type="button" variant="ghost" size="sm" disabled={sending || !available.some(a=>a.name===route[route.length-2])}
          onClick={()=>switchVoiceAgent(route[route.length-2])}><ArrowLeft/>Back to {label(route[route.length-2])}</Button>}
        {inCall && target!==callLead && <Button type="button" variant="outline" size="sm" disabled={sending || !available.some(a=>a.name===callLead)}
          onClick={()=>switchVoiceAgent(callLead)}><ArrowLeft/>Return to lead · {label(callLead)}</Button>}
        <span>{inCall
          ? "Replies from " + label(target) + " play aloud. Say “switch to” and a name, or “return to lead”."
          : busyTarget ? "Waiting for " + label(voiceTarget) + " to listen. You can choose another listening agent."
          : !available.length ? ""
          : speechNotice+" Each spoken turn is sent to the selected agent. The microphone reopens after their reply."}</span>
      </div>}
      {!inCall && canUseModels && <ProjectCrew room={room.room} voiceStandby/>}
      <details className="room-composer-disclosure"><summary>Audio settings</summary>
      <button type="button" disabled={recording} className="mt-2 mr-2 text-xs text-muted-foreground underline" onClick={()=>setVoiceOptions(!voiceOptions)}>Microphone setup</button>{!voiceOptions && !recording && browserLink}
        {outputControl}
      </details>
      {!inCall && canUseModels && <a className="room-composer-factory-link" href={"#/rooms/"+encodeURIComponent(room.room)+"?compose=factory-mic"}>Open factory call</a>}
      {!inCall && previousParticipants.length>0 && <details className="mt-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Recent participants · not listening ({previousParticipants.length})</summary>
        <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">{previousParticipants.map(a=><li key={a.name}><AgentMark agent={a.name}/> {voiceName(a)}</li>)}</ul>
      </details>}
    </section>}
    {target.startsWith("grok-bot/") && <p className="text-xs text-muted-foreground">Sending creates a task and shares its text and included context with the bot’s relay.</p>}
    {panel === "context" && context && !factoryMode && <section className="room-context-details room-composer-panel" aria-label="Included task context">
      <div className="flex items-center justify-between gap-2"><strong>Included task context</strong>
        <button type="button" className="underline" onClick={()=>{setPanel(null);input.current?.focus();}}>Close</button></div>
      <pre>{contextText(context)}</pre>
    </section>}
    {panel === "options" && !inCall && <section id={panelId + "-options"} aria-label="Message options" className="room-composer-panel room-composer-options">
    {canUseModels && !inCall && !context?.review && <div className="flex flex-wrap items-center gap-2">
      <ModelParticipant room={room.room} onSaved={(profiles, picked) => { setModels(profiles); changeRoute([...route, picked.author]); }} />
      {assignedTasks.filter(t => !context || t.id === context.taskId).map(t => <Button key={t.id} type="button" size="sm" variant="outline" disabled={sending || recording} onClick={() => answerTask(t.id, t.owner)}>Send task to model · {t.title}</Button>)}
    </div>}
    {people.length > 0 && !inCall && <RoomAgentNames room={room.room} agents={people} />}
      {output.canSpeak && <Button type="button" size="sm" variant={readAloud ? "secondary" : "ghost"}
        aria-pressed={readAloud} disabled={loading} onClick={() => {
          cursor.current = latestId; setReadAloud(!readAloud);
        }}><Volume2 />Read replies aloud</Button>}
      {serviceChoice}{outputControl}<p className="room-composer-keys"><kbd>Enter</kbd> send <span>·</span> <kbd>Shift + Enter</kbd> new line</p>
    </section>}
    {factoryMode && context && <p className="text-xs text-muted-foreground">Starts a new task in {room.label} with just this brief.</p>}
    {callHere && !call.active && call.status && <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
      <span>{call.status}</span>{call.draft && <Button type="button" size="sm" variant="outline" onClick={()=>{setDraft(call.draft);dismissFactoryCall();input.current?.focus();}}>Use transcript in draft</Button>}
      <button type="button" onClick={dismissFactoryCall} className="underline">Dismiss</button></div>}
    {factoryMode && canUseModels && <div className="room-composer-panel flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" disabled={!voiceSupported || !factory.selected || factory.finding || !!factory.issue || recording || sending || call.active}
        onClick={()=>{if(!factory.selected)return;output.stop();setReadAloud(false);setVoiceOptions(false);
          void startFactoryCall({room:room.room,project:factory.selected.path,expected_base:factory.selected.base,expected_head:factory.selected.head,
            lead:factory.setup.lead.trim(),worker:factory.setup.worker.trim(),reviewer:factory.setup.reviewer.trim()},engine,draft,onFactoryTaskReady,output.engine);}}>
        <Headphones/>Start hands-free call</Button>
      <details className="room-composer-disclosure"><summary>Audio settings</summary>{serviceChoice}{outputControl}{browserLink}</details>
      <span className="min-w-40 flex-1 text-xs text-muted-foreground">{engine==="local" ? "Speech stays on this Mac." : "Your browser may send audio to its speech service."} The call listens between replies. You’ll confirm the brief and draft PR by voice before the run starts.</span>
    </div>}
    {factoryMode && <FactoryFields room={room} run={factory} busy={sending}/>}
    {factoryMode && factoryError && <p role="alert" className="text-xs text-destructive">{factoryError}</p>}
    {parked && <div className="room-parked"><Bookmark size={13}/><small>Saved</small><span title={parked.text}>{parked.text}</span>
      <button type="button" disabled={sending || recording} title="Edit saved draft" aria-label="Edit saved draft" onClick={()=>{
        const previous=draft.trim()?{text:draft,to:target,mode}:null;
        changeMode(parked.mode);changeRoute([...route,parked.to]);setDrafts(old=>({...old,[parked.to]:parked.text}));park(previous);
      }}><Pencil size={13}/></button><button type="button" aria-label="Remove saved draft" onClick={()=>park(null)}><Trash2 size={13}/></button></div>}
    <input type="file" ref={attachmentInput} accept="text/*,.md,.json,.yaml,.yml,.toml,.ts,.tsx,.js,.rs,.py,.diff,.patch" hidden onChange={e=>void attach(e.target.files)}/>
    <PromptBox editor={<>
      {mention && mentions.length>0 && <div className="room-mention-menu" role="listbox" id={panelId+"-mentions"} aria-label="Mention an agent">
        {mentions.map((a,i)=><button type="button" role="option" aria-selected={choice%mentions.length===i} key={a.name} onMouseDown={e=>e.preventDefault()} onClick={()=>pickAgent(a.name)}><AgentMark agent={a.name}/>{a.label}<small>{a.status}</small></button>)}
      </div>}
      <Textarea autoFocus={factoryStart} ref={input} value={draft} readOnly={sending} onChange={e=>{
        const text=e.target.value, end=e.target.selectionStart;setDraft(text);setFactoryError("");
        const query=!consultation && !factoryMode && /(?:^|\s)@([^@\s]*)$/.exec(text.slice(0,end));setChoice(0);setMention(query?{from:end-query[1].length-1,to:end,query:query[1]}:null);
      }} rows={1} placeholder={consultation ? "Ask "+(workerName || "the worker")+" about this implementation…" : factoryMode ? "Give Claude a factory brief…" : target ? "Message " + label(target) + "…" : "Message your team…  @ to choose an agent"}
        aria-label="Message" aria-controls={mention?panelId+"-mentions":undefined} className="room-composer-input" onKeyDown={e=>{
          if (mention && mentions.length && !e.nativeEvent.isComposing) {
            if(e.key==="ArrowDown" || e.key==="ArrowUp"){e.preventDefault();setChoice((choice+mentions.length+(e.key==="ArrowDown"?1:-1))%mentions.length);return;}
            if(e.key==="Escape"){e.preventDefault();setMention(null);return;}
            if(e.key==="Enter" || e.key==="Tab"){e.preventDefault();pickAgent(mentions[choice%mentions.length].name);return;}
          }
          const plainEnter=isNonImeKey(e,"Enter") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !window.matchMedia("(pointer: coarse)").matches;
          if(isModifierSubmitKeyEvent(e.nativeEvent) || plainEnter){e.preventDefault();e.currentTarget.form?.requestSubmit();}
        }}/>
      {recording && <div className="room-live-transcript" role="status"><Mic size={13}/>{interim || phaseLabel}
        {(!localPhase || localPhase==="requesting") && browserLink}{localPhase && <button type="button" className="ml-auto underline" onClick={discardLocal}>Discard</button>}</div>}
    </>} actions={<>
      <PromptBoxActionsMenu triggerRef={optionsButton} disabled={sending||recording} focusEditor={()=>input.current?.focus()} actions={[
        ...(context && !context.review && !factoryMode ? [{label:"View task context",icon:Paperclip,run:()=>setPanel("context")}] : []),
        ...(canUseModels && !inCall && !consultation && !factoryMode ? [{label:"Start factory run",icon:Workflow,run:()=>changeMode("factory")}] : []),
        {label:"Attach text file",icon:Paperclip,run:()=>attachmentInput.current?.click()},
        {label:"Insert goal",icon:Target,run:()=>setDraft(old=>[old.trimEnd(),"Goal: \nAcceptance criteria: "].filter(Boolean).join("\n\n"))},
        {label:"Insert plan",icon:ListTodo,run:()=>setDraft(old=>[old.trimEnd(),"Plan the work, identify the files involved, and ask before implementing."].filter(Boolean).join("\n\n"))},
        {label:"Insert review snippet",icon:Code2,run:()=>setDraft(old=>[old.trimEnd(),"Review the exact commit, run relevant checks, and report any blockers."].filter(Boolean).join("\n\n"))},
        {label:"Save draft for later",icon:Bookmark,disabled:!draft.trim()||!!parked,run:()=>{park({text:draft,to:target,mode});setDraft("");}},
        {label:"Message options",icon:Settings2,run:()=>setPanel(panel==="options"?null:"options")},
      ]}/>
      {factoryMode && <Button type="button" size="sm" variant="ghost" disabled={sending || recording} onClick={()=>changeMode("chat")}><ArrowLeft/>Back to chat</Button>}
      {!consultation && !inCall && !factoryMode && <label className="room-composer-address" title="Choose recipient">{target ? <AgentMark agent={target}/> : <Users/>}<span className="room-composer-recipient">{target ? label(target) : context?.review ? "Reviewer" : "Team"}</span><ChevronDown/>
        <NativeSelect aria-label="Address next message to" value={target} disabled={sending||recording} onChange={e=>{setMention(null);changeRoute([...route,e.target.value]);input.current?.focus();}}>
        {!context?.review ? <option value="">Everyone in the project</option> : !target && <option value="" disabled>Choose reviewer</option>}
        {target && !people.some(a=>a.name===target) && <option value={target}>{label(target)} · not listening now</option>}
        {people.map(a=><option value={a.name} key={a.name}>{a.label} · {a.status}</option>)}</NativeSelect></label>}
      {!consultation && !inCall && !factoryMode && route.length>1 && <Button type="button" variant="ghost" size="icon-sm" aria-label={"Back to "+(label(route[route.length-2])||"everyone")} onClick={()=>changeRoute(route.slice(0,-1))}><ArrowLeft/></Button>}
      <span className="room-composer-spacer"/>
      {!inCall && <Button type="button" size="sm" className="room-voice-action" variant={recording?"secondary":"ghost"} aria-label={recording?"Finish dictation":"Dictate into draft"} title={recording?"Finish dictation":"Dictate into this message"}
        disabled={sending || localPhase==="requesting" || localPhase==="transcribing"} onClick={()=>{if(recording || (canDictate && (engine==="local" || reviewedVoice.current===engine)))dictate();else setVoiceOptions(!voiceOptions);}}>{recording?<Square/>:<Mic/>}{recording?"Finish":"Dictate"}</Button>}
      {!consultation && !factoryMode && !inCall && !recording && <Button ref={voiceButton} type="button" size="sm" className="room-voice-action" variant="ghost" aria-label="Discuss with an agent" title="Discuss with an agent" disabled={sending} aria-expanded={panel==="voice"}
        onClick={()=>{setVoiceOptions(false);setPanel(panel==="voice"?null:"voice");}}><Headphones/>Discuss</Button>}
    </>} submit={<Button data-promptbox-submit-action="" type="submit" size="icon" className="room-composer-send" aria-label={factoryMode?"Start factory run":consultation?"Send to worker":"Send message"} title={factoryMode?"Start factory run":consultation?"Send to worker":"Send message"}
        disabled={!draft.trim() || sending || recording || (consultation && !consultOpen) || (factoryMode && (!factory.allowed || !!factory.issue || new TextEncoder().encode(draft.trim()).length>8000)) || (!factoryMode && Boolean(context?.review)&&!target)}><ArrowUp/></Button>}
    />
    {factoryMode && new TextEncoder().encode(draft.trim()).length>8000 && <p role="alert" className="text-xs text-destructive">Shorten the brief to 8,000 UTF-8 bytes.</p>}
    {voiceOptions && !recording && <div className="flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
      {browserLink}{serviceChoice}<span className="min-w-40 flex-1">{probingSpeech ? "Checking available speech services…" : canDictate ? speechNotice + " Review the transcript before sending." : !window.isSecureContext ? "Open the desktop app, localhost or an HTTPS connection to use your microphone." : probeFailed ? "Could not reach the local speech service. Check the desktop connection and try again." : "Speech input is unavailable here. Try the local desktop app or a browser that supports speech recognition."}</span>
      <Button type="button" size="sm" variant="ghost" disabled={probingSpeech} onClick={()=>setSpeechCheck(n=>n+1)}>Check again</Button>
      {canDictate && !inCall && <Button type="button" size="sm" variant="secondary" disabled={sending}
        onClick={() => { reviewedVoice.current = engine; setVoiceOptions(false); dictate(); }}><Mic />Start dictation</Button>}
    </div>}
    <p role="status" className="empty:hidden text-xs text-muted-foreground">{notice || (recording && !localPhase ? "Listening… finish dictation to review your message." : "")}</p>
  </form>;
}
