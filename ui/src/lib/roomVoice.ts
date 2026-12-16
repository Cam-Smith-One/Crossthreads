import type { RoomMessage } from "../api";

export function parseRoomLink(hash: string) {
  const match = /^#\/rooms\/([^?]+)(?:\?(.*))?$/.exec(hash);
  if (!match) return null;
  try {
    const voice = new URLSearchParams(match[2]).get("voice")?.trim() || "";
    return { room: decodeURIComponent(match[1]), voice };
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
