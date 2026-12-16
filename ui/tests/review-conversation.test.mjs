import test from "node:test";
import assert from "node:assert/strict";
import {openReviewConversation,reviewAttachment,contextText,referencesTask} from "../src/lib/reviewConversation.ts";
import {parseRoomLink} from "../src/lib/roomVoice.ts";

const storage=new Map();
globalThis.window=Object.assign(new EventTarget(),{location:{hash:""}});
Object.defineProperty(globalThis,"sessionStorage",{configurable:true,value:{
  getItem:key=>storage.get(key)??null,setItem:(key,v)=>storage.set(key,v),
}});

test("review links pin an exact task, recipient and code snapshot without putting the patch in the URL",()=>{
  const input={room:"team/build?experiments",taskId:"tk_ab",taskTitle:"Logging",reviewer:"reviewer+1",
    branch:"fix/logger",commit:"a".repeat(40),diff:"+const example = 1;"};
  openReviewConversation(input);
  const hash=window.location.hash, parsed=parseRoomLink(hash);
  assert.equal(parsed.room,input.room);assert.equal(parsed.voice,input.reviewer);
  assert.equal(parsed.task,"tk_ab");assert.ok(!hash.includes("example"));
  assert.deepEqual(reviewAttachment(parsed.review,input.room,input.taskId),input);
  assert.equal(reviewAttachment(parsed.review,"other",input.taskId),undefined);
  assert.equal(reviewAttachment(parsed.review,input.room,"other"),undefined);
  openReviewConversation(input);assert.equal(window.location.hash,hash);
  openReviewConversation({...input,commit:"b".repeat(40)});assert.notEqual(window.location.hash,hash);
});

test("attached comments keep their location and oversized diffs are explicitly excerpted",()=>{
  const input={room:"team",taskId:"tk_ab",taskTitle:"Logging",reviewer:"reviewer",branch:"fix",commit:"ab",
    comment:{id:"C1",body:"Cover failure",path:"src/log.rs",line:13},diff:"🔥".repeat(3000)};
  openReviewConversation(input);
  const {review}=parseRoomLink(window.location.hash);
  const saved=reviewAttachment(review,input.room,input.taskId);
  assert.match(saved.diff,/excerpt truncated/);assert.ok(!saved.diff.includes("�"));
  const text=contextText({...input,review:saved});
  assert.match(text,/src\/log\.rs:13/);assert.match(text,/Cover failure/);assert.match(text,/Include tk_ab in your reply/);
  assert.ok(referencesTask(text,"tk_ab"));assert.ok(!referencesTask("tk_ab2 done","tk_ab"));
});
