import type {RoomMessage} from "../api";
import {projectActivity} from "./projectActivity.ts";

export interface TimelineEntry {
  messages:RoomMessage[];
  activity:boolean;
  dayStart:boolean;
  grouped:boolean;
  latest:string;
  task?:string;
  /** Agents talking among themselves: shown as one collapsible line. */
  chatter?:boolean;
  /** Who took part in a chatter run, in order of first appearance. */
  participants?:string[];
}

const toYou=(to?:string|null)=>!to || to==="human" || to==="you";
const sender=(m:RoomMessage)=>m.device ? m.author+"@"+m.device : m.author;
/** An agent's message to another agent (not to you, and not to the whole room). */
export function isAgentChatter(m:RoomMessage){
  return !m.human && !toYou(m.to) && m.to!=="all" && m.to!=="everyone";
}
/** Messages an agent addressed to you. */
export function isForYou(m:RoomMessage){
  return !m.human && (m.to==="human" || m.to==="you");
}

/** Group only structured progress. A conversation, outcome or day boundary always starts a row. */
export function timelineEntries(messages:RoomMessage[]):TimelineEntry[] {
  const entries:TimelineEntry[]=[];
  let previous:RoomMessage | undefined;
  for(const message of messages){
    const dayStart=!previous || new Date(previous.ts*1000).toDateString()!==new Date(message.ts*1000).toDateString();
    const info=projectActivity(message.author,message.text,message.human);
    const activity=info?.state==="step" || info?.state==="waiting";
    const tail=entries[entries.length-1];
    const sameScope=info?.task ? tail?.task===info.task : tail?.task===undefined && previous?.author===message.author;
    if(activity && tail?.activity && sameScope && previous?.room===message.room && !dayStart){
      tail.messages.push(message);
      tail.latest=info.title;
    } else {
      const grouped=!dayStart && !activity && !tail?.activity && previous?.author===message.author &&
        previous?.device===message.device && previous?.to===message.to && previous?.human===message.human &&
        message.ts-previous.ts<120;
      entries.push({messages:[message],activity,dayStart,grouped,latest:info?.title || "",task:info?.task});
    }
    previous=message;
  }
  return collapseChatter(entries);
}

/** Two or more agent-to-agent messages in a row (same day) become one chatter entry. */
function collapseChatter(entries:TimelineEntry[]):TimelineEntry[] {
  const out:TimelineEntry[]=[];
  let run:TimelineEntry[]=[];
  const flush=()=>{
    if(run.length>=2){
      const messages=run.flatMap(e=>e.messages);
      const participants:string[]=[];
      for(const m of messages)for(const who of [sender(m),m.to||""])if(who && !participants.includes(who))participants.push(who);
      out.push({messages,activity:false,dayStart:run[0].dayStart,grouped:false,latest:"",chatter:true,participants});
    } else out.push(...run);
    run=[];
  };
  for(const entry of entries){
    const chatty=!entry.activity && entry.messages.every(isAgentChatter);
    if(chatty && (!run.length || !entry.dayStart))run.push(entry);
    else { flush(); if(chatty)run.push(entry); else out.push(entry); }
  }
  flush();
  return out;
}
