import { Markdown } from "@/lib/markdown";
import { AgentMark } from "@/components/AgentMark";
import { ArrowRight, Check, ChevronRight, CircleAlert, Clock3, ExternalLink, GitCommitHorizontal, GitPullRequest, ListChecks, Workflow } from "lucide-react";
import { projectActivity, type ProjectActivity } from "@/lib/projectActivity";
import "./project-activity.css";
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
  if (!long) return <Markdown className="project-message-text" source={text}/>;
  const lead = text.split("\n").slice(0,5).join("\n").slice(0,420).trimEnd();
  return <div className="project-message-text"><Markdown className="project-message-preview" source={lead}/>
    <details className="project-more"><summary>Read full message</summary><Markdown source={text}/></details></div>;
}

// Activity icon/text rows and bounded output disclosure adapted from get-bb/bb
// packages/shared-ui/src/components/ui/activity-row{,-styles}.tsx and ToolCallDetailBlock.tsx.
// Copyright the BB contributors, MIT (public/licenses/bb-MIT.txt).
const activityHeadingClass:Record<ProjectActivity["state"],string>={
  step:"rounded-md bg-background/70 px-2 py-1 ring-1 ring-border/60",
  waiting:"rounded-md px-2 py-0.5",
  done:"rounded-md px-2 py-0.5",
  blocked:"rounded-md bg-destructive/5 px-2 py-1 ring-1 ring-destructive/20",
};
function ActivityReceipt({item,message,task,label}:{item:ProjectActivity;message:RoomMessage;task?:RoomTask;label:(alias:string)=>string}) {
  const Icon=item.pull ? GitPullRequest : item.state==="blocked" ? CircleAlert : item.state==="done" ? Check : item.state==="waiting" ? Clock3 : Workflow;
  const summary=item.summary && friendlyAgentText(item.summary,label);
  return <div className="agent-activity" data-state={item.state}>
    <div className={"agent-activity-heading "+activityHeadingClass[item.state]}><Icon size={15} aria-hidden="true"/><strong>{item.title}</strong></div>
    {summary && <Markdown className="agent-activity-summary" source={summary.length>260 ? summary.slice(0,257).trimEnd()+"…" : summary}/>}
    {(item.commit || item.pull || task) && <div className="agent-activity-meta">
      {item.commit && <code title={item.commit}><GitCommitHorizontal size={13}/>{item.commit.slice(0,12)}</code>}
      {item.pull && <a href={item.pull} target="_blank" rel="noreferrer">Draft PR #{item.pull.split("/").pop()}<ExternalLink size={12}/></a>}
      {task && <a href={taskRoomLink(message.room,task.id)}>View task<ChevronRight size={12}/></a>}
    </div>}
    {!!item.checks?.length && <details className="agent-activity-checks"><summary><ListChecks size={14}/>{item.checks.length} checks passed<ChevronRight size={12}/></summary>
      <ul>{item.checks.map((check,i)=><li key={i}><Check size={12}/>{check}</li>)}</ul></details>}
    <details className="agent-activity-output"><summary><ChevronRight size={12}/>Original message</summary><div>{linkedText(message.text)}</div></details>
  </div>;
}

export function ProjectMessage({message:m, grouped, label, tasks, currentTask}: {
  message: RoomMessage; grouped:boolean; label:(alias:string)=>string; tasks:RoomTask[]; currentTask?:string;
}) {
  const author = m.device ? m.author + "@" + m.device : m.author;
  const name = m.human ? "You" : label(author);
  const item = projectActivity(m.author,m.text,m.human);
  const task = item?.task && item.task !== currentTask ? tasks.find(t=>t.id===item.task) : undefined;
  const time = new Date(m.ts * 1000);
  const forYou = !m.human && (m.to === "human" || m.to === "you");
  const showRecipient = !!m.to && !forYou;
  return <article className="project-message" data-human={m.human} data-grouped={grouped} data-for-you={forYou || undefined} aria-label={"Message from " + name + (forYou ? " to you" : "")}>
    {!grouped && (m.human
      ? <span className="project-avatar" aria-hidden="true" data-tone="you">{initials(name)}</span>
      : <span className="project-avatar project-avatar-mark" aria-hidden="true" data-tone={identityTone(author)}><AgentMark agent={author}/></span>)}
    <div className="project-message-content">
      {(!grouped || item) && <header><strong title={author}>{name}</strong>
        {showRecipient && <span className="project-recipient"><ArrowRight size={11} aria-label="to"/>{label(m.to!)}</span>}
        <time dateTime={time.toISOString()} title={time.toLocaleString()}>{time.toLocaleTimeString(undefined,{hour:"2-digit",minute:"2-digit"})}</time></header>}
      {item ? <ActivityReceipt item={item} task={task} message={m} label={label}/> : <MessageBody text={friendlyAgentText(m.text,label)}/>}
    </div>
  </article>;
}
