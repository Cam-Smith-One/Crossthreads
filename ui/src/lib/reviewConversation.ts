/** A deliberate handoff from the task inspector to this tab's room composer. */
export interface ReviewAttachment {
  room: string;
  taskId: string;
  taskTitle: string;
  reviewer: string;
  branch: string;
  commit: string;
  diff?: string;
  comment?: { id: string; body: string; path?: string | null; line?: number | null };
}
export type ConversationContext = Pick<ReviewAttachment, "taskId" | "taskTitle" | "branch" | "commit"> & {
  review?: ReviewAttachment;
  reviewKey?: string;
};
const cacheKey = "ct-review-attachments-v1";
let memory: Record<string, ReviewAttachment> = {};

function readAttachments(): Record<string, ReviewAttachment> {
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(cacheKey) || "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? { ...saved, ...memory } : memory;
  } catch { return memory; }
}

function excerpt(text: string, bytes: number) {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= bytes) return text;
  return new TextDecoder().decode(encoded.subarray(0, bytes)).replace(/\uFFFD$/, "") + "\n[… excerpt truncated]";
}

export function taskRoomLink(room: string, task: string) {
  return "#/rooms/" + encodeURIComponent(room) + "?" + new URLSearchParams({task}).toString();
}

export function openReviewConversation(input: ReviewAttachment) {
  if (!input.room || !input.taskId || !input.reviewer.trim()) throw new Error("Choose a task and reviewer.");
  const attachment: ReviewAttachment = {
    room: input.room, taskId: input.taskId, taskTitle: input.taskTitle, reviewer: input.reviewer,
    branch: input.branch, commit: input.commit,
    ...(input.diff ? { diff: excerpt(input.diff, 6800) } : {}),
    ...(input.comment ? { comment: { id: input.comment.id, body: excerpt(input.comment.body, 3200),
      path: input.comment.path, line: input.comment.line } } : {}),
  };
  const attachments = readAttachments();
  const serial = JSON.stringify(attachment);
  const existing = Object.entries(attachments).find(([,value]) => JSON.stringify(value) === serial);
  const key = existing?.[0] || Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, "0")).join("");
  // Bound the local session payload; the public URL only includes the opaque key.
  delete attachments[key];
  memory = Object.fromEntries([...Object.entries(attachments), [key,attachment]].slice(-24));
  try { sessionStorage.setItem(cacheKey, JSON.stringify(memory)); } catch { /* The handoff still works in this tab. */ }
  const hash = taskRoomLink(input.room, input.taskId) + "&" + new URLSearchParams({voice: input.reviewer, review: key});
  if (window.location.hash === hash) window.dispatchEvent(new Event("ct-review-focus"));
  else window.location.hash = hash;
}

export function reviewAttachment(key: string, room: string, taskId: string) {
  if (!/^[a-f0-9]{24}$/.test(key)) return undefined;
  const a = readAttachments()[key];
  return a?.room === room && a.taskId === taskId && typeof a.reviewer === "string" ? a : undefined;
}

export function referencesTask(text: string, taskId: string) {
  // An explicit ID in a note or reply is sufficient; another task sharing a prefix isn't.
  return text.split(/[^a-zA-Z0-9_-]+/).includes(taskId);
}

export function contextText(context: ConversationContext) {
  const {taskId,taskTitle,branch,commit,review} = context;
  const rows = ["Task " + taskId + " · " + taskTitle];
  if (branch) rows.push("Branch: " + branch);
  if (commit) rows.push("Commit: " + commit);
  if (review?.comment) {
    const { id, body, path, line } = review.comment;
    rows.push("Review comment " + id + (path ? " · " + path + (line ? ":" + line : "") : "") + "\n" + body);
  }
  if (review?.diff) rows.push("Attached diff\n" + review.diff);
  rows.push("Reply with crossthreads_room_send and task_id=" + taskId + " to keep the reply in this conversation.");
  return rows.join("\n\n");
}
