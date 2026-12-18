import type { RoomMessage } from "../api";

export function parseRoomLink(hash: string) {
  const match = /^#\/rooms\/([^?]+)(?:\?(.*))?$/.exec(hash);
  if (!match) return null;
  try {
    const params = new URLSearchParams(match[2]);
    const voice = params.get("voice")?.trim() || "";
    const task = params.get("task")?.trim();
    const review = params.get("review")?.trim();
    const factory = params.get("compose") === "factory" && !voice && !review && !task;
    const factoryMic = params.get("compose") === "factory-mic" && !voice && !review && !task;
    return { room: decodeURIComponent(match[1]), voice, ...(factory ? {factory:true} : {}), ...(factoryMic ? {factoryMic:true} : {}), ...(task ? { task } : {}), ...(review ? { review } : {}) };
  } catch {
    return null;
  }
}

/** RoomSend normalizes me/to, and relay messages carry the sender's device separately. */
export function isVoiceReply(message: RoomMessage, target: string, history: RoomMessage[]) {
  if (message.human) return false;
  const sender = message.device ? message.author + "@" + message.device : message.author;
  if (sender.toLowerCase() !== target.toLowerCase()) return false;
  const to = message.to?.toLowerCase();
  if (!to || to === "human") return true;
  return history.some(m => m.room === message.room && m.human &&
    [m.author, m.device && m.author + "@" + m.device].some(name => name && name.toLowerCase() === to));
}

/** Keep the call path acyclic so Back follows the last handoff and the lead stays at the start. */
export function handoffRoute(route:string[], next:string) {
  const previous=route.indexOf(next);
  return previous<0 ? [...route,next] : route.slice(0,previous+1);
}

export function returnVoiceTarget(text:string,route:string[]) {
  const phrase=text.trim().replace(/[.!?]+$/,"").toLowerCase();
  if(/^(?:please )?(?:return|go back|switch back|take me back) to (?:my |the )?lead$/.test(phrase))return route[0] || "";
  if(/^(?:please )?(?:go back|switch back|go back to the previous agent)$/.test(phrase))return route[route.length-2] || route[0] || "";
  return null;
}

/** Only an explicit voice choice may keep an offline participant selected. */
export function chooseVoiceTarget(people:{name:string;listening:boolean}[],explicit:string,recipient:string,recent?:string){
  const find=(name:string|undefined)=>people.find(p=>p.name.toLowerCase()===name?.toLowerCase());
  if(explicit)return find(explicit)?.name || explicit;
  for(const name of [recipient,recent]){
    const agent=find(name);
    if(agent && agent.listening)return agent.name;
  }
  return people.find(agent=>agent.listening)?.name || "";
}
