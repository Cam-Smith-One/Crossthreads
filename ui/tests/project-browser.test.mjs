import test from "node:test";
import assert from "node:assert/strict";
import {projectRows, findProjectRows} from "../src/lib/projectBrowser.ts";

test("browse filters use exact project keys, named actors, and correct activity units", () => {
  const room = {room:"abc/widget",label:"Widget",messages:3,last_ts:100,agents:[{name:"codex-0101",seen:101,listening:true}],tasks:[{id:"tk_1",title:"Scope review",status:"doing",owner:"codex-0101",updated:103000}]};
  const thread = {id:"thread",title:"First design",repo_key:room.room,tools:["codex"],session_count:1,last_activity:"1970-01-01T00:01:42Z",device:"desktop"};
  const rows=projectRows(room,[thread,{...thread,id:"extra",repo_key:"abc/widget-other"}],()=> "Béa");
  assert.deepEqual(rows.map(r=>r.id),["tk_1","thread","codex-0101",room.room]);
  assert.deepEqual(findProjectRows(rows,"béa scope").map(r=>r.id),["tk_1"]);
  assert.deepEqual(findProjectRows(rows,"codex desktop").map(r=>r.id),["thread"]);
  assert.equal(rows.find(r=>r.kind==="thread").device,"desktop");
});
