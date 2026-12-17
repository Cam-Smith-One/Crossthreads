import test from "node:test";
import assert from "node:assert/strict";
import {projectRows, findProjectRows, projectTasks} from "../src/lib/projectBrowser.ts";

test("browse filters use exact project keys, named actors, and correct activity units", () => {
  const room = {room:"abc/widget",label:"Widget",messages:3,last_ts:100,agents:[{name:"codex-0101",seen:101,listening:true}],tasks:[{id:"tk_1",title:"Scope review",status:"doing",owner:"codex-0101",updated:103000}]};
  const thread = {id:"thread",title:"First design",repo_key:room.room,tools:["codex"],session_count:1,last_activity:"1970-01-01T00:01:42Z",device:"desktop"};
  const rows=projectRows(room,[thread,{...thread,id:"extra",repo_key:"abc/widget-other"}],()=> "Béa");
  assert.deepEqual(rows.map(r=>r.id),["tk_1","thread","codex-0101",room.room]);
  assert.deepEqual(findProjectRows(rows,"béa scope").map(r=>r.id),["tk_1"]);
  assert.deepEqual(findProjectRows(rows,"codex desktop").map(r=>r.id),["thread"]);
  assert.equal(rows.find(r=>r.kind==="thread").device,"desktop");
});

test("project task list prioritizes blockers and launch requests while keeping recent work visible", () => {
  const tasks = ["done","todo","blocked","doing","cancelled"].map((status,i)=>({
    id:status, title:status, status, updated:i+1,
  }));
  const rows = projectRows({room:"org/widget",agents:[],tasks,asks_here:["todo"],last_ts:0,messages:0},[],s=>s);
  const ids = filter => projectTasks(rows,filter).map(row=>row.id);
  assert.deepEqual(ids("All"),["blocked","todo","cancelled","doing","done"]);
  assert.deepEqual(ids("Active"),["blocked","todo","doing"]);
  assert.deepEqual(ids("Needs input"),["blocked","todo"]);
  assert.match(rows.find(row=>row.id==="todo").detail,/Needs permission/);
});
