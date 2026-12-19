import type { RoomView } from "../api";

export type PresenceState = "speaking" | "working" | "listening" | "away";

export interface Presence {
  name: string;
  state: PresenceState;
  /** Title of the task it is doing, if any. */
  task?: string;
  claims: string[];
  seenLabel: string;
}

const ORDER: Record<PresenceState, number> = { speaking: 0, working: 1, listening: 2, away: 3 };

function same(a: string, b: string) {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x === y || x.split("@")[0] === y || y.split("@")[0] === x;
}

function ago(ts: number, now: number) {
  const s = Math.max(0, Math.floor(now / 1000 - ts));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/**
 * One entry per room member (model and bot routes excluded: they have no
 * presence). Speaking wins over working, working over listening; an agent that
 * is neither listening nor holding a task in progress is away.
 */
export function presence(room: Pick<RoomView, "agents" | "tasks" | "claims">, speaking = "", now = Date.now()): Presence[] {
  return room.agents
    .filter(a => !a.name.startsWith("provider/") && !a.name.startsWith("grok-bot/"))
    .map(a => {
      const doing = (room.tasks ?? []).find(t => t.status === "doing" && t.owner && same(t.owner, a.name));
      const state: PresenceState = speaking && same(speaking, a.name) ? "speaking" : doing ? "working" : a.listening ? "listening" : "away";
      return {
        name: a.name, state, task: doing?.title,
        claims: (room.claims ?? []).filter(c => same(c.holder, a.name)).map(c => c.path),
        seenLabel: ago(a.seen, now),
      };
    })
    .sort((x, y) => ORDER[x.state] - ORDER[y.state] || x.name.localeCompare(y.name));
}
