import { StartAgentButton } from "./StartAgentButton";
import { restartableAgents } from "@/lib/startAgent";
import { pocketVoiceFor } from "@/lib/pocketVoices";
import { AgentMark } from "@/components/AgentMark";
import * as React from "react";
import { ArrowLeft, ArrowLeftRight, ArrowUp, Bookmark, Headphones, ListTodo, Mic, MicOff, Paperclip, Pencil, Phone, PhoneOff, Square, Trash2, Users, Volume2, Workflow, X } from "lucide-react";
import { createPortal } from "react-dom";
import { chooseFactoryConfirmation, dismissFactoryCall, endFactoryCall, factoryCallSnapshot, finishFactoryTurn, resumeFactoryAudio, skipFactoryAudio, startFactoryCall, subscribeFactoryCall } from "@/lib/factoryCall";
import { workerConsultationOpen, consultationAction, factoryRoleActivity } from "@/lib/factoryConversation";
import { FactoryCard } from "./FactoryCard";
import { Picker } from "./Picker";
import { projectRoster } from "@/lib/projectRoster";
import { impliedRecipient, parseSlash, slashSuggestions, SNIPPETS } from "@/lib/composerCommands";
import { speechServicePreference } from "@/lib/speechService";
import { PromptBox, PromptBoxActionsMenu } from "./PromptBox";
import { appendTranscript, autoGrowTextarea, isModifierSubmitKeyEvent, isNonImeKey } from "@/lib/bbComposer";
import { useGrokBot } from "./GrokBot";
import { captureLocalSpeech, localSpeechSeconds } from "@/lib/localSpeech";
import { listen } from "@/lib/factoryCallAudio";
import { factoryVoiceTurn, type FactoryRunSummary, openProjectBrowser, localSpeechStatus, transcribeLocalSpeech, createWorkspaceTask, assignGrokBot, getRoomProviders, sendProviderTurn, type RoomProvider, postToRoom, type RoomView, type RoomMessage } from "@/api";
import { PROVIDERS } from "./ModelParticipant";
import { contextText, taskRoomLink, type ConversationContext } from "@/lib/reviewConversation";
import { useSpeechOutput } from "./useSpeechOutput";
import { chooseVoiceTarget, handoffRoute, isVoiceReply, returnVoiceTarget } from "@/lib/roomVoice";
import { useProjectAgentName, spokenAgentText, voiceHandoff } from "@/lib/projectAgents";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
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

export function RoomComposer({ taskRun, factoryStart=false, factoryMic=false, context, defaultRecipient = "", canUseModels = false, requestedVoice = "", room, messages, loading, onSent, onError, onFactoryTaskReady, onOpenTeam }: {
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
  onOpenTeam?: () => void;
  onError: (message: string) => void;
}) {
  const label = useProjectAgentName(room.room);
  // Factory runs start from a card in the conversation, never a composer mode.
  const factoryMode = false as boolean;
  const [factoryCard,setFactoryCard] = React.useState<{brief:string}|null>(()=>(factoryMic || factoryStart) && canUseModels ? {brief:""} : null);
  const [streamCards,setStreamCards] = React.useState<HTMLElement|null>(null);
  React.useEffect(()=>{setStreamCards(document.getElementById("ct-stream-cards"));},[room.room]);
  const [consultId,setConsultId]=React.useState("");
  const [returnSent,setReturnSent]=React.useState("");
  const consultation=Boolean(consultId) && !factoryMode;
  const [speechActors,setSpeechActors]=React.useState<string[]>([]);
  const consultRequest=React.useRef<{payload:string;id:string}|null>(null);
  const continuedInChat=React.useRef("");
  const consultOpen=workerConsultationOpen(taskRun) && taskRun?.id!==returnSent;
  const activity=taskRun ? factoryRoleActivity(taskRun) : [];
  const workerName=taskRun?.record && label(taskRun.record.worker);
  const leadName=taskRun?.record && label(taskRun.record.lead);
  const call=React.useSyncExternalStore(subscribeFactoryCall,factoryCallSnapshot);
  const [mention,setMention] = React.useState<{from:number;to:number;query:string}|null>(null);
  const [choice,setChoice] = React.useState(0);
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
  React.useEffect(()=>{
    if(call.active || !call.task || call.task!==context?.taskId || !consultOpen || !taskRun?.record || taskRun.id!==call.run || continuedInChat.current===taskRun.id)return;
    continuedInChat.current=taskRun.id;
    setConsultId(taskRun.id);
    setRoute([taskRun.record.worker]);
    setPanel(null);
    input.current?.focus();
  },[call.active,call.task,call.run,context?.taskId,consultOpen,taskRun]);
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
  const [service]=React.useState<"local"|"browser"|null>(()=>speechServicePreference());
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
  const output=useSpeechOutput(canUseModels,voiceOptions || panel==="voice",setNotice);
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
  const people = projectRoster(room.agents, new Set(target ? [target] : [])).filter(a => !a.name.startsWith("provider/") && !a.name.startsWith("grok-bot/")).map(a => ({
    name: a.name, label: label(a.name), listening: a.listening, status: a.listening ? "listening" : "not listening now",
  })).concat(readyModels.map(m => ({
    name: m.author, label: label(m.author, m.model), listening: true, status: PROVIDERS[m.id],
  })));
  if (bot?.ready && bot.author) people.push({name:bot.author, label:label(bot.author), listening:true, status:"relay routine"});
  const roster = React.useRef(people);
  roster.current = people;
  const available = people.filter(agent => agent.listening);
  const implied = !target && !consultation ? impliedRecipient(draft, people) : null;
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
        announceSpeaker(sender,playback);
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
      const ready=(stop:()=>void)=>{capture.stop=stop;setLocalPhase("recording");};
      const transcribing=()=>{capture.stop=undefined;setLocalPhase("transcribing");};
      let text: string;
      if(direct){
        text=await listen("local",controller.signal,ready,transcribing,()=>{},setInterim);
      }else{
        const wav=await captureLocalSpeech(controller.signal,ready);
        controller.signal.throwIfAborted();
        transcribing();
        text=(await transcribeLocalSpeech(wav,controller.signal)).text;
      }
      if(controller.signal.aborted || !live.current)return;
      if(!text?.trim())throw new Error("No words were recognized. Try again or type your brief.");
      applyTranscript(text.trim(),direct);
    } catch(e) {
      if(!controller.signal.aborted && live.current)speechFailure(e instanceof DOMException ? e.name : "Local dictation: "+String(e).replace(/^Error:\s*/,""));
    } finally {
      if(localCapture.current===capture){localCapture.current=null;setLocalPhase(null);setRecording(false);setInterim("");}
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
      const rows = Array.from(e.results);
      spoken = rows.filter(row=>row.isFinal!==false).map(row=>row[0].transcript).join(" ").trim();
      setInterim(rows.map(row=>row[0].transcript).join(" ").trim());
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
    input.current?.focus();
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
  async function runSlash(slash: NonNullable<ReturnType<typeof parseSlash>>) {
    if (slash.name === "goal" || slash.name === "plan" || slash.name === "review") {
      setDraft([slash.rest, SNIPPETS[slash.name]].filter(Boolean).join("\n\n"));
      input.current?.focus();
      return;
    }
    if (slash.name === "factory") {
      if (!canUseModels) throw new Error("Factory runs start from the desktop app on this computer.");
      setFactoryCard({brief: slash.rest});
      setDraft("");
      return;
    }
    if (!slash.rest) throw new Error("Add a title after /task, for example: /task Fix the login copy");
    const title = Array.from(slash.rest).slice(0, 100).join("").trim();
    const {task} = await createWorkspaceTask(room.room, title, slash.rest.length > 100 ? slash.rest : "", crypto.randomUUID());
    setDraft("");
    window.location.hash = taskRoomLink(room.room, task.id);
  }
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim() || sending || submitLock.current || recording || (context?.review && !target)) return;
    submitLock.current=true;
    setSending(true);
    try {
      const slash = !consultation ? parseSlash(draft) : null;
      if (slash) { await runSlash(slash); return; }
      if(consultation){await sendConsultation(consultationAction(draft),draft.trim());}
      else {
        const recipient=target || implied?.name || "";
        await post(draft.trim(),recipient);
        if(!consultOpen && (recipient ? !available.some(agent=>agent.name===recipient) : !available.length))
          setNotice("Message posted. "+(recipient ? label(recipient)+" can read it when they check in." : "Your crew can read it when an agent checks in."));
      }
      setDraft("");
      onSent();
      if (live.current && document.activeElement === document.body) input.current?.focus();
    }
    catch (err) { onError(String(err)); }
    finally { submitLock.current=false;setSending(false); }
  }
  function announceSpeaker(sender:string,playback:Promise<void>|void) {
    window.dispatchEvent(new CustomEvent("ct-voice-speaking",{detail:sender}));
    Promise.resolve(playback).finally(()=>window.dispatchEvent(new CustomEvent("ct-voice-speaking",{detail:""})));
  }
  // The presence strip and sidebar links can address the next message.
  React.useEffect(()=>{
    const onAddress=(e:Event)=>{const name=(e as CustomEvent<string>).detail;if(!name)return;
      if(inCall)switchVoiceAgent(name);else{setMention(null);changeRoute([...route,name]);input.current?.focus();}};
    window.addEventListener("ct-address",onAddress);
    return ()=>window.removeEventListener("ct-address",onAddress);
  });
  React.useEffect(()=>{
    if(/[?&]compose=task\b/.test(window.location.hash) && !draft){setDraft("/task ");input.current?.focus();}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  async function openSpeechBrowser() {
    if(openingBrowser)return;
    setOpeningBrowser(true);
    if(localCapture.current)discardLocal();
    if(mic.current){window.clearTimeout(speechStartTimer.current);mic.current.onend=mic.current.onresult=mic.current.onerror=null;mic.current.abort();mic.current=null;setRecording(false);setInterim("");}
    try {
      await openProjectBrowser(room.room,context?.taskId,consultation ? undefined : (inCall ? target : requestedVoice || target) || undefined,false);
      setNotice("Opened this project in your system browser. Allow microphone access there. Your draft stays here.");
    } catch(e) {setNotice(String(e).replace(/^Error:\s*/,""));}
    finally {setOpeningBrowser(false);}
  }
  function mute() {
    if(callTurn==="paused"){setCallTurn("ready");return;}
    ++playbackGeneration.current;stopCallCapture();output.stop();setCallTurn("paused");
  }
  function toggleVoice() {
    if(inCall){endCall();return;}
    if(voiceSupported && voiceListening){setPanel(null);startCall();return;}
    setPanel(panel==="voice"?null:"voice");
  }
  const speechNotice=engine==="local" ? "On-device dictation uses this Mac’s speech model. Record up to "+localSpeechSeconds+" seconds." : "Your browser may send audio to its speech service.";
  const phaseLabel=localPhase==="requesting" ? "Waiting for microphone permission…" : localPhase==="transcribing" ? "Transcribing on this Mac…" : localPhase==="recording" ? "Recording on this Mac · up to 40 seconds" : "Listening…";
  const callHere=call.room===room.room && (!call.task || !context || call.task===context.taskId);
  // Agents who won't read the next message: the addressed one if it's away, or
  // everyone when nobody is listening.
  const typedRecipient = target || implied?.name;
  const chatWaiting = !consultation && !consultOpen && !inCall && !call.active && panel!=="voice" &&
    (typedRecipient ? !available.some(agent=>agent.name===typedRecipient) : !available.length);
  const [restartable,setRestartable]=React.useState<Set<string>>();
  React.useEffect(()=>{
    if(!chatWaiting || !canUseModels){setRestartable(undefined);return;}
    let active=true;
    restartableAgents(room.room).then(agents=>{if(active)setRestartable(agents);}).catch(()=>{});
    return ()=>{active=false;};
  },[chatWaiting,canUseModels,room.room]);
  const candidate=typedRecipient || (restartable?.size ? [...restartable][0] : undefined);
  const canReconnect=!!candidate && !!restartable?.has(candidate) &&
    !room.agents.some(agent=>agent.name===candidate && (agent.listening || Date.now()/1000-agent.seen<120)) &&
    !(room.tasks ?? []).some(task=>task.owner===candidate && task.status==="doing" && Date.now()-task.updated<120000);
  const agentProblem = !available.length || !!busyTarget;
  const voiceProblem = probingSpeech || output.status==="checking" ? "Checking voice on this device…"
    : !canDictate ? (!window.isSecureContext ? "Voice needs the desktop app, localhost or HTTPS." : "Voice input isn’t available in this browser.")
    : !output.canSpeak ? "Choose a voice output to hear replies."
    : !available.length ? "No agents are listening. Open Team to reconnect or start a factory call."
    : busyTarget ? label(voiceTarget)+" isn’t listening. Pick another agent." : "";
  const callState = recording ? "Listening to you" : callTurn==="playing" ? "Speaking" : callTurn==="waiting" ? label(target)+" is on it…" : callTurn==="paused" ? "Muted" : busyTarget ? "Waiting for the agent to listen" : "Your turn";
  const recipientOptions = [
    ...(!context?.review ? [{value:"",label:"Everyone",detail:"The whole project room",icon:<Users size={14}/>}] : []),
    ...(target && !people.some(a=>a.name===target) ? [{value:target,label:label(target),detail:"not listening now",icon:<AgentMark agent={target}/>}] : []),
    ...people.map(a=>({value:a.name,label:a.label,detail:a.status,icon:<AgentMark agent={a.name}/>})),
  ];
  const slashMenu = !mention && !consultation ? slashSuggestions(draft) : [];
  const factoryCardNode = factoryCard && canUseModels && <FactoryCard room={room} brief={factoryCard.brief} canCall={voiceSupported && !call.active}
    onClose={()=>setFactoryCard(null)} onStarted={setNotice} onFactoryTaskReady={onFactoryTaskReady}
    onCall={(setup,brief)=>{output.stop();setReadAloud(false);setFactoryCard(null);void startFactoryCall(setup,engine,brief,onFactoryTaskReady,output.engine);}}/>;

  return <form onSubmit={send} className="room-composer" onKeyDown={e => {
    if (e.key !== "Escape" || !panel || inCall || recording || e.defaultPrevented) return;
    setPanel(null);
    setVoiceOptions(false);
    voiceButton.current?.focus();
  }}>
    {factoryCardNode && (streamCards ? createPortal(factoryCardNode, streamCards) : factoryCardNode)}

    {call.active && callHere ? <section className="factory-voice" aria-label="Hands-free factory call">
      <div className="voice-bar" data-live="">
        <span className="voice-bar-icon"><Phone size={15}/></span>
        <span className="voice-bar-text" role="status">
          <strong>{({opening:"Opening microphone",listening:"Listening now",transcribing:"Transcribing",preparing:"Preparing audio",speaking:"Speaking",waiting:"Factory call"})[call.phase]}</strong>
          <small>{call.status}</small>
        </span>
        {call.phase==="listening" && call.level!==undefined && <meter className="factory-mic-meter work-pattern-meter" min={0} max={100} value={call.level} aria-label="Live microphone level"/>}
        {call.phase==="listening" && <Button type="button" size="sm" variant="secondary" onClick={finishFactoryTurn}><Square/>Done speaking</Button>}
        {(call.phase==="preparing" || call.phase==="speaking") && <Button type="button" size="sm" variant="ghost" onClick={skipFactoryAudio}>{call.phase==="speaking" ? "Interrupt" : "Skip audio"}</Button>}
        <Button type="button" size="sm" variant="outline" onClick={endFactoryCall}><PhoneOff/>{call.task ? "Continue in chat" : "End audio"}</Button>
      </div>
      {call.caption && <div className="factory-voice-receipt" aria-label="Live transcript"><strong>Live transcript</strong><span>{call.caption}</span></div>}
      {(call.confirmation || (!call.caption && call.transcript)) && <div className="factory-voice-receipt">
        <strong>{call.confirmation ? "Brief" : "Heard"}</strong>
        <span>{call.confirmation ? call.draft : call.transcript}</span>
        {call.confirmation && <p>{call.confirmation}</p>}
        {call.confirmationReady && <>
          {call.transcript && call.transcript!==call.draft && <p>Last heard: {call.transcript}</p>}
          <div className="flex w-full flex-wrap gap-2">
            <Button type="button" size="sm" onClick={()=>chooseFactoryConfirmation("confirm")}>Confirm factory run</Button>
            <Button type="button" size="sm" variant="outline" onClick={()=>chooseFactoryConfirmation("change")}>Change brief</Button>
          </div>
        </>}
      </div>}
    </section> : inCall ? <section className="voice-bar" aria-label="Voice" data-live="">
      <span className="voice-bar-icon"><AgentMark agent={target}/></span>
      <span className="voice-bar-text"><strong>{label(target)}</strong><small>{interim || callState}</small></span>
      <span className="voice-level" data-on={recording || callTurn==="playing" || undefined} aria-hidden><i/><i/><i/><i/></span>
      {available.length>1 && <Picker label="Talk to another agent" value={target} side="top" align="end" onChange={switchVoiceAgent} className="voice-bar-switch"
        options={available.map(a=>({value:a.name,label:voiceName(a),detail:a.name===callLead?"lead · "+a.status:a.status,icon:<AgentMark agent={a.name}/>}))}>
        <ArrowLeftRight size={14} aria-hidden/><span>Switch</span></Picker>}
      <Button type="button" size="sm" variant="ghost" aria-pressed={callTurn==="paused"} disabled={sending} onClick={mute}>
        {callTurn==="paused" ? <><Mic/>Unmute</> : <><MicOff/>Mute</>}</Button>
      {callTurn==="playing" && <Button type="button" size="sm" variant="ghost" onClick={()=>{++playbackGeneration.current;output.stop();setCallTurn("ready");}}>Interrupt</Button>}
      <Button type="button" size="sm" variant="outline" onClick={endCall}><PhoneOff/>Continue in chat</Button>
    </section> : panel==="voice" && <section className="voice-bar" aria-label="Voice">
      <span className="voice-bar-icon"><Headphones size={15}/></span>
      <span className="voice-bar-text"><strong>Voice</strong><small>{voiceProblem || "Ready. Choose who to talk to, then start."}</small></span>
      {!voiceProblem || (agentProblem && available.length > 0) ? <>
        {available.length>0 && <Picker label="Talk to" value={voiceListening ? voiceTarget : ""} side="top" align="end" onChange={v=>setVoiceChoice(v)}
          options={available.map(a=>({value:a.name,label:voiceName(a),detail:a.status,icon:<AgentMark agent={a.name}/>}))}>
          {voiceListening ? <><AgentMark agent={voiceTarget}/><span>{label(voiceTarget)}</span></> : <span>Choose an agent</span>}</Picker>}
        <Button type="button" size="sm" disabled={!voiceListening || sending || loading} onClick={startCall}><Mic/>Start</Button>
      </> : voiceSupported && canUseModels && !available.length
        ? <Button asChild size="sm" variant="outline"><a href={"#/rooms/" + encodeURIComponent(room.room) + "?compose=factory-mic"}>Open factory call</a></Button>
        : !agentProblem && <a className="voice-bar-fix" href="#/settings/voices">Fix in Settings</a>}
      <button type="button" className="ct-icon-button" aria-label="Close voice" onClick={()=>setPanel(null)}><X size={15}/></button>
    </section>}

    {activity.length>0 && context && !context.review && <ul className="factory-agent-activity" aria-label="Factory agent activity">
      {activity.map(item=><li key={item.role}><AgentMark agent={item.agent}/><span><strong>{label(item.agent)}</strong><small>{item.role} · {item.status}</small></span></li>)}
    </ul>}
    {canUseModels && !context?.review && !inCall && !call.active && (taskRun?.voice_handoff || consultation) && <section className="voice-bar" aria-label="Factory worker consultation">
      <span className="voice-bar-icon"><AgentMark tech="codex"/></span>
      <span className="voice-bar-text"><strong>{workerName || "Worker"} consultation</strong><small>{consultOpen ? "Review is paused. Ask about this implementation until "+new Date(taskRun!.voice_until!*1000).toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"})+"." :
        taskRun?.voice_phase==="returning" || (taskRun?.voice_phase==="worker" && returnSent===taskRun.id) ? "Returning the conversation to "+leadName+"." :
        taskRun?.status==="running" && (!taskRun.voice_phase || taskRun.voice_phase==="waiting_worker") ? "The worker is implementing. Questions open here before review." :
        taskRun ? "Closed. Follow the task thread for the review." : "Checking…"}</small></span>
      {consultOpen && voiceSupported && taskRun && <Button type="button" size="sm" variant="ghost" disabled={sending || recording}
        onClick={()=>{output.stop();setReadAloud(false);void resumeFactoryAudio(room.room,taskRun,engine,output.engine,label);}}><Headphones/>Resume voice</Button>}
      {consultOpen && !consultation && <Button type="button" size="sm" disabled={sending || recording} onClick={()=>{setConsultId(taskRun!.id);changeRoute([taskRun!.record!.worker]);setPanel(null);setMention(null);input.current?.focus();}}>Ask {workerName}</Button>}
      {consultOpen && <Button type="button" size="sm" variant="outline" disabled={sending || recording} onClick={returnToFactoryLead}><ArrowLeft/>{consultation && draft.trim() ? "Send and return to " : "Return to "}{leadName}</Button>}
      {consultation && <Button type="button" size="sm" variant="ghost" disabled={sending || recording} onClick={()=>{setConsultId("");setSpeechActors([]);setReadAloud(false);changeRoute([""]);}}>Done</Button>}
    </section>}

    {context?.review && <div className="room-review-attachment">
      <details>
        <summary><Paperclip size={13}/> {context.review.comment ? "Review comment attached" : context.review.diff ? "Diff excerpt attached" : "Review context attached"}</summary>
        <pre>{contextText(context)}</pre>
      </details>
      <a href={taskRoomLink(room.room,context.taskId)}>Remove attachment</a>
      {target.startsWith("provider/") && <p>Sending shares this attachment with the selected model provider.</p>}
    </div>}
    {target.startsWith("grok-bot/") && <p className="text-xs text-muted-foreground">Sending creates a task and shares its text and included context with the bot’s relay.</p>}
    {panel === "context" && context && <section className="room-context-details room-composer-panel" aria-label="Included task context">
      <div className="flex items-center justify-between gap-2"><strong>Included task context</strong>
        <button type="button" className="underline" onClick={()=>{setPanel(null);input.current?.focus();}}>Close</button></div>
      <pre>{contextText(context)}</pre>
    </section>}
    {assignedTasks.filter(t => !context || t.id === context.taskId).length>0 && !inCall && <div className="flex flex-wrap items-center gap-2">
      {assignedTasks.filter(t => !context || t.id === context.taskId).map(t => <Button key={t.id} type="button" size="sm" variant="outline" disabled={sending || recording} onClick={() => answerTask(t.id, t.owner)}>Send task to model · {t.title}</Button>)}
    </div>}
    {callHere && !call.active && call.status && <div role="status" className="flex flex-wrap items-center gap-2 text-xs">
      <span>{call.status}</span>{call.status.includes("Microphone check") && <Button type="button" size="sm" variant="outline" onClick={()=>{setFactoryCard({brief:call.draft});dismissFactoryCall();}}>Reopen voice setup</Button>}{call.draft && <Button type="button" size="sm" variant="outline" onClick={()=>{setDraft(call.draft);dismissFactoryCall();input.current?.focus();}}>Use transcript in draft</Button>}
      <button type="button" onClick={dismissFactoryCall} className="underline">Dismiss</button></div>}
    {parked && <div className="room-parked"><Bookmark size={13}/><small>Saved</small><span title={parked.text}>{parked.text}</span>
      <button type="button" disabled={sending || recording} title="Edit saved draft" aria-label="Edit saved draft" onClick={()=>{
        const previous=draft.trim()?{text:draft,to:target,mode:"chat" as const}:null;
        changeRoute([...route,parked.to]);setDrafts(old=>({...old,[parked.to]:parked.text}));park(previous);
      }}><Pencil size={13}/></button><button type="button" aria-label="Remove saved draft" onClick={()=>park(null)}><Trash2 size={13}/></button></div>}
    {chatWaiting && <div className="room-composer-away">
      <span>{typedRecipient ? "Messages to "+label(typedRecipient)+" stay in this thread until they check in." : "Messages stay in this thread until an agent checks in."}</span>
      {canReconnect && candidate ? <StartAgentButton room={room.room} agent={candidate} name={label(candidate)} onError={onError} onStarted={setNotice}/>
       : onOpenTeam && <Button type="button" size="sm" variant="ghost" onClick={onOpenTeam}>Open Team</Button>}
    </div>}
    <input type="file" ref={attachmentInput} accept="text/*,.md,.json,.yaml,.yml,.toml,.ts,.tsx,.js,.rs,.py,.diff,.patch" hidden onChange={e=>void attach(e.target.files)}/>
    <PromptBox editor={<>
      {mention && mentions.length>0 && <div className="room-mention-menu" role="listbox" id={panelId+"-mentions"} aria-label="Mention an agent">
        {mentions.map((a,i)=><button type="button" role="option" aria-selected={choice%mentions.length===i} key={a.name} onMouseDown={e=>e.preventDefault()} onClick={()=>pickAgent(a.name)}><AgentMark agent={a.name}/>{a.label}<small>{a.status}</small></button>)}
      </div>}
      {slashMenu.length>0 && <div className="room-mention-menu" role="listbox" id={panelId+"-slash"} aria-label="Commands">
        {slashMenu.map((c,i)=><button type="button" role="option" aria-selected={choice%slashMenu.length===i} key={c.name} onMouseDown={e=>e.preventDefault()} onClick={()=>{setDraft("/"+c.name+" ");input.current?.focus();}}>
          <code>/{c.name}</code><small>{c.hint}</small></button>)}
      </div>}
      <Textarea autoFocus={factoryStart} ref={input} value={draft} readOnly={sending} onChange={e=>{
        const text=e.target.value, end=e.target.selectionStart;setDraft(text);
        const query=!consultation && /(?:^|\s)@([^@\s]*)$/.exec(text.slice(0,end));setChoice(0);setMention(query?{from:end-query[1].length-1,to:end,query:query[1]}:null);
      }} rows={1} placeholder={consultation ? "Ask "+(workerName || "the worker")+" about this implementation…" : target ? "Message " + label(target) + "…" : "Message the room. Start with a name to address an agent, or / for commands"}
        aria-label="Message" aria-controls={mention?panelId+"-mentions":slashMenu.length?panelId+"-slash":undefined} className="room-composer-input" onKeyDown={e=>{
          const menu = mention && mentions.length ? mentions.length : slashMenu.length;
          if (menu && !e.nativeEvent.isComposing) {
            if(e.key==="ArrowDown" || e.key==="ArrowUp"){e.preventDefault();setChoice((choice+menu+(e.key==="ArrowDown"?1:-1))%menu);return;}
            if(e.key==="Escape" && mention){e.preventDefault();setMention(null);return;}
            if(e.key==="Tab" || (e.key==="Enter" && mention)){e.preventDefault();
              if(mention)pickAgent(mentions[choice%mentions.length].name);else setDraft("/"+slashMenu[choice%slashMenu.length].name+" ");return;}
          }
          const plainEnter=isNonImeKey(e,"Enter") && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !window.matchMedia("(pointer: coarse)").matches;
          if(isModifierSubmitKeyEvent(e.nativeEvent) || plainEnter){e.preventDefault();e.currentTarget.form?.requestSubmit();}
        }}/>
      {recording && !inCall && <div className="room-live-transcript" role="status"><Mic size={13}/>{interim || phaseLabel}
        {localPhase && <button type="button" className="ml-auto underline" onClick={discardLocal}>Discard</button>}</div>}
    </>} actions={<>
      <PromptBoxActionsMenu triggerRef={optionsButton} disabled={sending||recording} focusEditor={()=>input.current?.focus()} actions={[
        {label:"Attach text file",icon:Paperclip,run:()=>attachmentInput.current?.click()},
        ...(context && !context.review ? [{label:"View task context",icon:Paperclip,run:()=>setPanel("context")}] : []),
        ...(canUseModels && !consultation ? [{label:"Start factory run",icon:Workflow,run:()=>{setFactoryCard({brief:draft.trim()});setDraft("");}}] : []),
        ...(!consultation ? [{label:"New task thread",icon:ListTodo,run:()=>setDraft("/task "+draft.trimStart())}] : []),
        ...(output.canSpeak && !inCall ? [{label:readAloud?"Stop reading replies aloud":"Read replies aloud",icon:Volume2,run:()=>{cursor.current=latestId;setReadAloud(!readAloud);}}] : []),
        {label:"Save draft for later",icon:Bookmark,disabled:!draft.trim()||!!parked,run:()=>{park({text:draft,to:target,mode:"chat"});setDraft("");}},
      ]}/>
      {!consultation && !inCall && <Picker label="Address next message to" value={target} disabled={sending||recording} side="top" filter={recipientOptions.length>7}
        onChange={v=>{setMention(null);changeRoute([...route,v]);input.current?.focus();}} options={recipientOptions} className="room-composer-address">
        {target ? <AgentMark agent={target}/> : implied ? <AgentMark agent={implied.name}/> : <Users/>}
        <span className="room-composer-recipient">{target ? label(target) : implied ? implied.label : context?.review ? "Choose reviewer" : "Everyone"}</span>
      </Picker>}
      {implied && <span className="room-composer-implied">from your message</span>}
      <span className="room-composer-spacer"/>
      {!inCall && <Button type="button" size="icon-sm" className="room-voice-action" variant={recording?"secondary":"ghost"} aria-label={recording?"Finish dictation":"Dictate into this message"} title={recording?"Finish dictation":"Dictate into this message"}
        disabled={sending || localPhase==="requesting" || localPhase==="transcribing"} onClick={()=>{if(recording || (canDictate && (engine==="local" || reviewedVoice.current===engine)))dictate();else setVoiceOptions(!voiceOptions);}}>{recording?<Square/>:<Mic/>}</Button>}
      {!consultation && <Button ref={voiceButton} type="button" size="sm" className="room-voice-action" variant={inCall?"secondary":"ghost"} aria-pressed={inCall} disabled={sending && !inCall}
        title={inCall?"Turn voice off":"Turn voice on: talk to the room and hear each agent in its own voice"} onClick={toggleVoice}><Headphones/>Voice</Button>}
    </>} submit={<Button data-promptbox-submit-action="" type="submit" size="icon" className="room-composer-send" aria-label={consultation?"Send to worker":"Send message"} title={consultation?"Send to worker":"Send message"}
        disabled={!draft.trim() || sending || recording || (consultation && !consultOpen) || (Boolean(context?.review)&&!target)}><ArrowUp/></Button>}
    />
    {voiceOptions && !recording && <div className="room-composer-hint">
      <span>{probingSpeech ? "Checking available speech services…" : canDictate ? speechNotice + " Review the transcript before sending." : !window.isSecureContext ? "Open the desktop app, localhost or an HTTPS connection to use your microphone." : probeFailed ? "Could not reach the local speech service." : "Speech input isn’t available here."}</span>
      {canDictate && <button type="button" className="underline" disabled={sending} onClick={() => { reviewedVoice.current = engine; setVoiceOptions(false); dictate(); }}>Start dictation</button>}
      {canUseModels && !canDictate && <button type="button" className="underline" disabled={openingBrowser} onClick={openSpeechBrowser}>{openingBrowser?"Opening…":"Open in system browser"}</button>}
      <button type="button" className="underline" disabled={probingSpeech} onClick={()=>setSpeechCheck(n=>n+1)}>Check again</button>
      <a className="underline" href="#/settings/voices">Voice settings</a>
    </div>}
    <p role="status" className="empty:hidden text-xs text-muted-foreground">{notice || (recording && !localPhase && !inCall ? "Listening… finish dictation to review your message." : "")}</p>
  </form>;
}
