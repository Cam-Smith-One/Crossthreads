import { Fragment, useMemo } from "react";
import { ArrowRight, ChevronRight, MessagesSquare, Workflow } from "lucide-react";
import type {RoomMessage, RoomTask} from "@/api";
import {timelineEntries} from "@/lib/projectTimeline";
import {AgentMark} from "./AgentMark";
import {ProjectMessage} from "./ProjectMessage";

export function ProjectTimeline({messages,tasks,label,dayLabel,currentTask}:{
  messages:RoomMessage[];tasks:RoomTask[];label:(alias:string)=>string;dayLabel:(ts:number)=>string;currentTask?:string;
}){
  const entries=useMemo(()=>timelineEntries(messages),[messages]);
  return <>{entries.map(entry=>{
    const first=entry.messages[0];
    const route=entry.messages.find(m=>m.to && !["human","you"].includes(m.to));
    const actor=route && (route.device ? route.author+"@"+route.device : route.author);
    return <Fragment key={first.id}>
      {entry.dayStart && <div className="project-day"><span>{dayLabel(first.ts)}</span></div>}
      {entry.chatter ? <details className="project-chatter">
        <summary><ChevronRight size={13} className="activity-toggle"/><MessagesSquare size={14} aria-hidden="true"/>
          <span className="chatter-marks">{entry.participants!.slice(0,3).map(p=><AgentMark key={p} agent={p}/>)}</span>
          <strong>{joinNames(entry.participants!.map(p=>label(p)))}</strong><small>{entry.messages.length} messages between agents</small>
        </summary>
        <div className="activity-group-steps">{entry.messages.map((message,i)=>
          <ProjectMessage key={message.id} message={message} currentTask={currentTask} tasks={tasks} label={label}
            grouped={i>0 && entry.messages[i-1].author===message.author && entry.messages[i-1].device===message.device}/>)}</div>
      </details> : entry.activity ? <details className="project-activity-group">
        <summary><ChevronRight size={13} className="activity-toggle"/><Workflow size={14} aria-hidden="true"/>
          <strong>{entry.latest}</strong>
          {route?.to && actor && <span className="activity-route">{!route.human && <AgentMark agent={actor}/>}
            {route.human ? "You" : label(actor)}<ArrowRight aria-label="to" size={11}/><AgentMark agent={route.to}/>{label(route.to)}</span>}
          {entry.messages.length>1 && <small>{entry.messages.length} steps</small>}
        </summary>
        <div className="activity-group-steps">{entry.messages.map(message=>
          <ProjectMessage key={message.id} message={message} currentTask={currentTask} tasks={tasks} label={label} grouped={false}/>)}</div>
      </details> : <ProjectMessage message={first} currentTask={currentTask} tasks={tasks} label={label} grouped={entry.grouped}/>}
    </Fragment>;
  })}</>;
}

function joinNames(names:string[]){
  if(names.length<=2)return names.join(" and ");
  return names.slice(0,-1).join(", ")+" and "+names[names.length-1];
}
