import type {RoomMessage} from "../api";
import {projectActivity} from "./projectActivity.ts";

export interface TimelineEntry {
  messages:RoomMessage[];
  activity:boolean;
  dayStart:boolean;
  grouped:boolean;
  latest:string;
  task?:string;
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
  return entries;
}
