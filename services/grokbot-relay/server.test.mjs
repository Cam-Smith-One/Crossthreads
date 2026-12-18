import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { configFromEnv, createRelay } from "./server.mjs";

const task = {id:"ct-123", bot:"reviewer", title:"Review draft", brief:"Discuss the supplied paragraph."};

async function harness(t, handler) {
  const dir = mkdtempSync(join(tmpdir(),"ct-routine-relay-"));
  const key = randomBytes(32).toString("base64url");
  const cfg = configFromEnv({
    RELAY_PUBLIC_ORIGIN:"https://relay.example", RELAY_DESKTOP_KEY:key,
    RELAY_DB:join(dir,"relay.db"), RELAY_BOTS_JSON:JSON.stringify({
      reviewer:{url:"https://official.example/routine",key:"test-routine-key"}
    }), RELAY_TASK_TTL_SECONDS:"60",
  });
  let server, base, now = Date.now();
  const deliveries = [];
  async function restart() {
    if(server) await new Promise(r=>server.close(r));
    server = createRelay(cfg,{clock:()=>now,send: async(url,req)=>{
      assert.equal(url,"https://official.example/routine");
      assert.equal(req.headers.authorization,"Bearer test-routine-key");
      assert.equal(req.redirect,"error");
      deliveries.push(JSON.parse(req.body));
      return (await handler?.(deliveries.at(-1))) ?? new Response("accepted",{status:200});
    }});
    await new Promise(r=>server.listen(0,"127.0.0.1",r));
    base = "http://127.0.0.1:"+server.address().port;
  }
  async function api(path, data, auth=key) {
    const res = await fetch(base+path,{method:data===undefined?"GET":"POST",
      headers:{"content-type":"application/json",authorization:"Bearer "+auth},
      body:data===undefined?undefined:JSON.stringify(data)});
    return {code:res.status, json:await res.json()};
  }
  await restart();
  t.after(async()=>{await new Promise(r=>server.close(r));rmSync(dir,{recursive:true,force:true});});
  return {api,deliveries,restart,advance:ms=>{now+=ms;}};
}

test("one delivery, task-scoped callback, durable result and immutable replay",async t=>{
  const {api,deliveries,restart}=await harness(t);
  assert.equal((await api("/v1/tasks",task,"wrong")).code,401);
  const deliveriesRace=await Promise.all([api("/v1/tasks",task),api("/v1/tasks",task)]);
  assert.deepEqual(deliveriesRace.map(r=>r.code).sort(),[200,202]);
  assert.deepEqual(deliveriesRace[0].json,{id:task.id,bot:task.bot,status:"pending"});
  assert.equal(deliveries.length,1);
  const {callback}=deliveries[0];
  assert.equal(callback.url,"https://relay.example/v1/results/ct-123");
  assert.deepEqual(deliveries[0].task,task);
  assert.equal((await api("/v1/tasks",{...task,brief:"changed"})).code,409);
  await api("/v1/tasks",{...task,id:"another"});
  assert.equal((await api("/v1/results/another",{answer:"no"},callback.bearer)).code,401);
  assert.equal((await api("/v1/tasks/ct-123",undefined,callback.bearer)).code,401);
  await restart();
  const answers=await Promise.all([api("/v1/results/ct-123",{answer:"yes"},callback.bearer),api("/v1/results/ct-123",{answer:"yes"},callback.bearer)]);
  assert.deepEqual(answers.map(r=>r.code),[200,200]);
  assert.equal((await api("/v1/results/ct-123",{answer:"changed"},callback.bearer)).code,409);
  await restart();
  assert.deepEqual((await api("/v1/tasks/ct-123")).json,{id:task.id,bot:task.bot,status:"complete",answer:"yes"});
  assert.equal((await api("/v1/tasks",task)).json.status,"complete");
  assert.equal(deliveries.length,2);
});

test("uncertain delivery accepts a late answer; expired IDs never redispatch", async t=>{
  const {api,advance,deliveries}=await harness(t,()=>{throw Error("upstream secret detail");});
  const r=await api("/v1/tasks",task);
  assert.equal(r.json.status,"pending");
  assert.doesNotMatch(r.json.error,/secret detail/);
  assert.equal((await api("/v1/results/ct-123",{answer:"ok"},deliveries[0].callback.bearer)).code,200);
  await api("/v1/tasks",{...task,id:"expires"});
  advance(61_000);
  assert.equal((await api("/v1/tasks/expires")).json.status,"expired");
  assert.equal((await api("/v1/results/expires",{answer:"late"},deliveries[1].callback.bearer)).code,410);
  assert.equal((await api("/v1/tasks",{...task,id:"expires"})).json.status,"expired");
  assert.equal(deliveries.length,2);
});

test("failed upstream and invalid requests keep the integration bounded",async t=>{
  const {api,deliveries}=await harness(t,()=>new Response("private error",{status:403}));
  assert.equal((await api("/v1/tasks",{...task,bot:"other"})).code,404);
  assert.equal((await api("/v1/tasks",{...task,url:"https://elsewhere.example"})).code,400);
  assert.equal((await api("/v1/tasks",{...task,brief:"q".repeat(17_000)})).code,400);
  assert.equal((await api("/v1/tasks",{...task,brief:"q".repeat(300_000)})).code,413);
  assert.equal(deliveries.length,0);
  assert.equal((await api("/v1/tasks",task)).json.status,"failed");
  assert.doesNotMatch(JSON.stringify((await api("/v1/tasks/ct-123")).json),/private error|routine-key/);
  assert.equal((await api("/v1/tasks/missing")).code,404);
  assert.equal((await api("/v1/results/ct-123",{answer:"no"},deliveries[0].callback.bearer)).code,409);
});

test("weak desktop keys, untrusted public origins and HTTP routines are rejected",()=>{
  const env={RELAY_PUBLIC_ORIGIN:"https://relay.example",RELAY_DESKTOP_KEY:"a".repeat(43),RELAY_BOTS_JSON:'{"b":{"url":"https://bot.example","key":"test"}}'};
  assert.throws(()=>configFromEnv({...env,RELAY_DESKTOP_KEY:"demo"}));
  assert.throws(()=>configFromEnv({...env,RELAY_PUBLIC_ORIGIN:"http://relay.example"}));
  assert.throws(()=>configFromEnv({...env,RELAY_BOTS_JSON:'{"b":{"url":"http://bot.example","key":"test"}}'}));
});
