import type { RoomTask, RoomView } from "../api";

export interface SidebarRoute {
  page: string;
  room?: string;
  task?: string;
}

/** Where the address points: #/rooms/<room>?task=<id>, #/search/ask, … */
export function sidebarRoute(hash: string, fallback = "rooms"): SidebarRoute {
  const m = /^#\/?([^/?]*)(?:\/([^?]*))?(?:\?(.*))?$/.exec(hash);
  const page = m?.[1] || fallback;
  if (page !== "rooms") return { page };
  let room: string | undefined;
  try { room = m?.[2] ? decodeURIComponent(m[2]) : undefined; } catch { room = undefined; }
  const task = new URLSearchParams(m?.[3] || "").get("task") || undefined;
  return { page, room, task };
}

const RANK: Record<RoomTask["status"], number> = { blocked: 0, doing: 1, todo: 2, done: 3, cancelled: 4 };
const LIMIT = 6;

/**
 * Task threads to list under a project: anything that needs you first, then
 * work in progress, then the most recently updated. Finished and cancelled
 * tasks only fill the remaining space. Returns how many were left out.
 */
export function sidebarTasks(room: Pick<RoomView, "tasks" | "asks_here">, all = false): { tasks: RoomTask[]; hidden: number } {
  const asks = new Set(room.asks_here ?? []);
  const sorted = [...(room.tasks ?? [])].sort((a, b) =>
    Number(asks.has(b.id)) - Number(asks.has(a.id)) || RANK[a.status] - RANK[b.status] || b.updated - a.updated);
  const shown = all ? sorted : sorted.slice(0, LIMIT);
  return { tasks: shown, hidden: sorted.length - shown.length };
}
