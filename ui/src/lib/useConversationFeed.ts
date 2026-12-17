import { useEffect, useRef, useState } from "react";
import { getRoomMessagePage, getRoomMessages, getTaskMessages, type RoomMessage } from "@/api";

const pageSize = 80;

/** A chronological window, with independent cursors for live arrivals and older history. */
export function useConversationFeed(room:string, task?:string) {
  const key=JSON.stringify([room,task]);
  const [feed,setFeed]=useState({key,rows:[] as RoomMessage[],loading:true,error:false,earlier:false,loadingEarlier:false});
  const controls=useRef({refresh:()=>{},older:()=>{}});
  useEffect(()=>{
    let active=true, refreshing=false, paging=false, first=true, latest=0, oldest=0;
    setFeed({key,rows:[],loading:true,error:false,earlier:false,loadingEarlier:false});
    if(!room){controls.current={refresh:()=>{},older:()=>{}};return;}
    const read=(before?:number)=>task ? getTaskMessages(room,task,before,pageSize) : getRoomMessagePage(room,before,pageSize);
    async function refresh(){
      if(refreshing || !active)return;
      refreshing=true;
      try{
        let rows:RoomMessage[];
        if(first || task){
          rows=await read();
          // Catch up if multiple pages arrived while the tab was hidden.
          if(!first){
            let page=rows;
            while(active && page.length===pageSize && page[0].id>latest){
              page=await read(page[0].id);
              rows=[...page,...rows];
            }
            rows=rows.filter(m=>m.id>latest);
          }
        } else rows=await getRoomMessages(room,latest);
        if(!active)return;
        const initial=first;
        if(initial || !oldest)oldest=rows[0]?.id ?? 0;
        latest=rows[rows.length-1]?.id ?? latest;
        first=false;
        setFeed(previous=>({...previous,rows:initial ? rows : rows.length ? [...previous.rows,...rows] : previous.rows,
          earlier:initial ? rows.length===pageSize : previous.earlier,loading:false,error:false}));
      }catch{if(active)setFeed(previous=>({...previous,loading:false,error:true}));}
      finally{refreshing=false;}
    }
    async function older(){
      if(!active || paging || !oldest)return;
      paging=true;
      setFeed(previous=>({...previous,loadingEarlier:true}));
      try{
        const rows=await read(oldest);
        if(!active)return;
        oldest=rows[0]?.id ?? oldest;
        setFeed(previous=>({...previous,rows:[...rows,...previous.rows],earlier:rows.length===pageSize,loadingEarlier:false,error:false}));
      }catch{if(active)setFeed(previous=>({...previous,loadingEarlier:false,error:true}));}
      finally{paging=false;}
    }
    controls.current={refresh,older};
    void refresh();
    const check=()=>{if(document.visibilityState==="visible")void refresh();};
    const timer=window.setInterval(check,2000);
    document.addEventListener("visibilitychange",check);
    return ()=>{active=false;window.clearInterval(timer);document.removeEventListener("visibilitychange",check);};
  },[key,room,task]);
  return {...feed,rows:feed.key===key ? feed.rows : [],refresh:()=>controls.current.refresh(),loadEarlier:()=>controls.current.older()};
}
