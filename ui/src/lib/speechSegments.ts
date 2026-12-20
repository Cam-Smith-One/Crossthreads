const encoder=new TextEncoder();

/** Each RPC accepts up to 1200 UTF-8 bytes. Prefer natural pauses and keep the first audio short. */
export function speechSegments(text:string):string[]{
  const segments:string[]=[];
  let current="";
  for(const word of text.trim().split(/\s+/)){
    let next=current ? current+" "+word : word;
    if(encoder.encode(next).length>700){
      if(current)segments.push(current);
      current="";
      for(const letter of word){
        if(encoder.encode(current+letter).length>700){segments.push(current);current="";}
        current+=letter;
      }
    }else current=next;
    if(current.length>40 && /[.!?。！？][”"']?$/.test(current)){segments.push(current);current="";}
  }
  if(current)segments.push(current);
  return segments;
}
