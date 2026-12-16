import { ArrowRight, CheckCheck, CornerDownRight, GitPullRequest } from "lucide-react";
import type { RoomMessage, RoomTask } from "@/api";
import { friendlyAgentText } from "@/lib/projectAgents";
import { taskRoomLink } from "@/lib/reviewConversation";

export function initials(name: string) {
  const words = name.split(/[\s\-_.@]+/).filter(Boolean);
  if (words.length < 2) return Array.from(words[0] || "?").slice(0,2).join("").toUpperCase();
  return (Array.from(words[0])[0] + Array.from(words[1])[0]).toUpperCase();
}
export function identityTone(name: string) {
  let hash = 0;
  for (const c of name) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return String(hash % 5);
}

function receipt(text: string) {
  const [line, ...lines] = text.split("\n");
  const assignment = /^Task (tk_[a-f\d]+) for you: (.+)$/i.exec(line);
  if (assignment) return {id:assignment[1], title:assignment[2], action:"Assigned task", body:lines.join("\n").replace(/\n?When you start, call crossthreads_task\([\s\S]*$/, "").trim(), icon:CornerDownRight};
  const state = /^(tk_[a-f\d]+) is (doing|done|blocked|cancelled|todo): (.+)$/i.exec(line);
  if (state) return {id:state[1], title:state[3], action:({doing:"Started task",done:"Returned result",blocked:"Needs help",cancelled:"Cancelled task",todo:"Queued task"} as Record<string,string>)[state[2].toLowerCase()], body:lines.join("\n"), icon:CheckCheck};
  const decision = /^(APPROVE|REQUEST_CHANGES) (rv_[a-f\d]+) ([a-f\d]{40,64}) (tk_[a-f\d]+)$/i.exec(line.trim());
  if (decision) return {id:decision[4], title:decision[3].slice(0,10), action:decision[1].toUpperCase()==="APPROVE" ? "Submitted approval" : "Requested changes", body:lines.join("\n"), icon:GitPullRequest};
}

/** Preserve the transcript text and make explicit web links usable. */
function linkedText(text: string) {
  const pattern = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>]+)/gi;
  const nodes = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const raw = match[2] || match[3];
    const url = raw.replace(/[.,;:!?\])]+$/, "");
    nodes.push(text.slice(end,start));
    nodes.push(<a key={start} href={url} target="_blank" rel="noreferrer">{match[1] || url}</a>);
    if (!match[1]) nodes.push(raw.slice(url.length));
    end = start + match[0].length;
  }
  nodes.push(text.slice(end));
  return nodes;
}
function MessageBody({text}: {text:string}) {
  const long = text.length > 1300 || text.split("\n").length > 15;
  if (!long) return <div className="project-message-text">{linkedText(text)}</div>;
  const lead = text.split("\n").slice(0,5).join("\n").slice(0,420).trimEnd();
  return <div className="project-message-text">{linkedText(lead)}<details className="project-more"><summary>Read full message</summary><div>{linkedText(text.slice(lead.length))}</div></details></div>;
}

export function ProjectMessage({message:m, grouped, label, tasks}: {
  message: RoomMessage; grouped:boolean; label:(alias:string)=>string; tasks:RoomTask[];
}) {
  const author = m.device ? m.author + "@" + m.device : m.author;
  const name = m.human ? "You" : label(author);
  const item = !m.human ? receipt(m.text) : undefined;
  const task = item && tasks.find(t=>t.id===item.id);
  const time = new Date(m.ts * 1000);
  return <article className="project-message" data-human={m.human} data-grouped={grouped} aria-label={"Message from " + name}>
    {!grouped && <span className="project-avatar" aria-hidden="true" data-tone={m.human ? "you" : identityTone(author)}>{initials(name)}</span>}
    <div className="project-message-content">
      {!grouped && <header><strong title={author}>{name}</strong>
        {m.to && <span className="project-recipient"><ArrowRight size={11} aria-label="to"/>{label(m.to)}</span>}
        <time dateTime={time.toISOString()} title={time.toLocaleString()}>{time.toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"})}</time></header>}
      {item ? <div className="project-receipt">
        <span className="project-receipt-kind"><item.icon size={14}/>{item.action}</span>
        {task ? <a href={taskRoomLink(m.room,task.id)}>{friendlyAgentText(item.title,label)}</a> : <strong>{friendlyAgentText(item.title,label)}</strong>}
        {item.body && <MessageBody text={friendlyAgentText(item.body,label)}/>}
        <details><summary>Original message</summary><pre>{m.text}</pre></details>
      </div> : <MessageBody text={friendlyAgentText(m.text,label)}/>}
    </div>
  </article>;
}
