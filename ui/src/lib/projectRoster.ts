import type { RoomAgent } from "../api";

/** Keep live addresses distinct and collapse old launches of the same named crew seat. */
export function projectRoster(agents: RoomAgent[], preferred = new Set<string>()): RoomAgent[] {
  const groups = new Map<string, RoomAgent[]>();
  for (const agent of agents) {
    const key = agent.name.toLowerCase().replace(/^([\p{L}\p{N}][\p{L}\p{N}_-]{0,31})-[a-f\d]{8,32}(?=@|$)/u, "$1");
    const group = groups.get(key);
    if (group) group.push(agent);
    else groups.set(key, [agent]);
  }
  return [...groups.values()].flatMap(group => {
    const listening = group.filter(agent => agent.listening);
    if (listening.length) return [...listening, ...group.filter(agent => !agent.listening && preferred.has(agent.name))];
    return [group.reduce((best, agent) => {
      const preference = Number(preferred.has(agent.name)) - Number(preferred.has(best.name));
      return preference > 0 || (preference === 0 && agent.seen > best.seen) ? agent : best;
    })];
  }).sort((a,b) => Number(b.listening) - Number(a.listening) || b.seen - a.seen);
}
