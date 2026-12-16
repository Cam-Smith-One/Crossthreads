import type { RoomView, ThreadSummary } from "../api";

export type ProjectRow = {
  kind: "chat" | "task" | "thread" | "agent";
  id: string;
  title: string;
  detail: string;
  updated: number;
  tools?: string[];
  device?: string | null;
};

const taskStatus = {todo:"To do", doing:"In progress", blocked:"Blocked", done:"Done", cancelled:"Cancelled"};

export function projectRows(room: RoomView, threads: ThreadSummary[], name: (alias: string) => string): ProjectRow[] {
  const rows: ProjectRow[] = [{
    kind:"chat", id:room.room, title:"Project chat",
    detail:room.messages + (room.messages === 1 ? " message" : " messages"), updated:room.last_ts * 1000,
  }];
  for (const task of room.tasks || []) rows.push({
    kind:"task", id:task.id, title:task.title, updated:task.updated,
    detail:[taskStatus[task.status], task.owner ? name(task.owner) : "Unassigned", task.branch].filter(Boolean).join(" · "),
  });
  for (const thread of threads) {
    if (thread.repo_key !== room.room) continue;
    rows.push({kind:"thread", id:thread.id, title:thread.title, tools:thread.tools, device:thread.device,
      updated:Date.parse(thread.last_activity || "") || 0,
      detail:[thread.tools.join(", "), thread.session_count + (thread.session_count === 1 ? " session" : " sessions"), thread.device].filter(Boolean).join(" · ")});
  }
  for (const agent of room.agents) rows.push({
    kind:"agent", id:agent.name, title:name(agent.name), updated:agent.seen * 1000,
    detail:agent.listening ? "Listening" : "Last seen",
  });
  return rows.sort((a,b)=>b.updated - a.updated || a.title.localeCompare(b.title));
}

export function findProjectRows(rows: ProjectRow[], query: string) {
  const tokens = query.toLowerCase().trim().split(/\s+/);
  return rows.filter(row => {
    const haystack = [row.title,row.detail,row.id,row.kind].join(" ").toLowerCase();
    return tokens.every(word=>haystack.includes(word));
  });
}
