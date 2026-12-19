import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { followFactoryTask } from "../src/lib/followFactoryTask.ts";

test("auto-follow opens only its receipt's assigned task, even with a newer concurrent run", async () => {
  let calls = 0;
  const opened = [];
  const controller = new AbortController();
  const done = Promise.withResolvers();
  followFactoryTask("mine", controller.signal, async () => ({runs:[
    {id:"other",task:"wrong",status:"running"},
    {id:"mine",task:++calls === 1 ? null : "tk_correct",status:"running"},
  ]}), async task => { opened.push(task); done.resolve(); return true; }, assert.fail, 1);
  await done.promise;
  assert.deepEqual(opened,["tk_correct"]);
  controller.abort();
});

test("navigation while the run lookup is in flight cancels the follow", async () => {
  const response = Promise.withResolvers();
  const controller = new AbortController();
  followFactoryTask("mine",controller.signal,()=>response.promise,assert.fail,assert.fail,1);
  controller.abort();
  response.resolve({runs:[{id:"mine",task:"tk_returned_late",status:"running"}]});
  await wait(5);
});
