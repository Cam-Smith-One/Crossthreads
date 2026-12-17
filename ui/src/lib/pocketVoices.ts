export const pocketVoices=["alba","cosette","fantine","eponine","azelma","marius","javert","jean"] as const;
export type PocketVoice=typeof pocketVoices[number];
export type VoiceRole="lead"|"worker"|"reviewer";
const defaults:Record<VoiceRole,PocketVoice>={lead:"alba",worker:"cosette",reviewer:"fantine"};
const rotating=["alba","cosette","fantine","eponine","azelma"] as const;
export const roleVoiceKey=(role:VoiceRole)=>"ct-pocket-role:"+role;
export const agentVoiceKey=(room:string,address:string)=>"ct-pocket-agent:"+JSON.stringify([room,address]);
function persona(address:string){
  return address.normalize("NFKC").trim().toLowerCase().replace(/-[\da-f]{8,32}(?=@|$)/i,"");
}
const nameKey=(room:string,name:string)=>"ct-pocket-name:"+JSON.stringify([room,persona(name)]);
export function savedPocketVoice(key:string):PocketVoice|undefined{
  try{const value=localStorage.getItem(key);return pocketVoices.find(voice=>voice===value);}catch{return undefined;}
}
export function saveAgentVoice(room:string,address:string,name:string,value:string){
  for(const key of [agentVoiceKey(room,address),nameKey(room,address),nameKey(room,name)]){
    if(value)localStorage.setItem(key,value);else localStorage.removeItem(key);
  }
}
export function pocketVoiceFor(room:string,address:string,role?:VoiceRole,name?:string):PocketVoice{
  const exact=savedPocketVoice(agentVoiceKey(room,address)) || savedPocketVoice(nameKey(room,address)) || (name && savedPocketVoice(nameKey(room,name)));
  if(exact)return exact;
  const inferred=role || (/^codex(?:[-@]|$)/i.test(address)?"worker":/^claude(?:[-@]|$)/i.test(address)?"lead":undefined);
  if(inferred)return savedPocketVoice(roleVoiceKey(inferred)) || defaults[inferred];
  let hash=0;
  for(const c of persona(address))hash=(Math.imul(31,hash)+c.codePointAt(0)!)>>>0;
  return rotating[hash%rotating.length];
}
