import type { RoomMessage } from "../api";

export function parseRoomLink(hash: string) {
  const match = /^#\/rooms\/([^?]+)(?:\?(.*))?$/.exec(hash);
  if (!match) return null;
  try {
    const params = new URLSearchParams(match[2]);
    const voice = params.get("voice")?.trim() || "";
    const task = params.get("task")?.trim();
    const review = params.get("review")?.trim();
    return { room: decodeURIComponent(match[1]), voice, ...(task ? { task } : {}), ...(review ? { review } : {}) };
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
