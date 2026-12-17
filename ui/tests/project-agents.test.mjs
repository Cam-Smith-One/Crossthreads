import test from "node:test";
import assert from "node:assert/strict";
import { getProjectAgentNames, projectAgentName, saveProjectAgentNames, spokenAgentText, voiceHandoff } from "../src/lib/projectAgents.ts";

const store = new Map();
globalThis.window = new EventTarget();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem(key) { return store.get(key) ?? null; },
  setItem(key, value) { store.set(key, value); },
}});

test("a project rename retains the exact address and seeds later sessions of its roster member", () => {
  const id = "design-lead-deadbeef01234567";
  saveProjectAgentNames("acme/design", { [id]: "Élodie 李" });
  assert.equal(getProjectAgentNames("acme/design")[id], "Élodie 李");
  assert.equal(projectAgentName("acme/design","design-lead-01234567"), "Élodie 李");
  assert.equal(projectAgentName("other",id), "design lead");
  saveProjectAgentNames("acme/design", { [id]:"Ada" });
  assert.equal(projectAgentName("acme/design",id+"@studio"), "Ada");
  assert.equal(spokenAgentText(id+" returned tk_cabc100.", alias=>projectAgentName("acme/design",alias)), "Ada returned the task.");
  assert.equal(projectAgentName("other","claude-1234cafe"), "Claude");
  assert.equal(spokenAgentText("béa-1234cafe reviewed", alias => projectAgentName("other",alias)), "Béa reviewed");
});

test("explicit voice routing resolves a unique live name without changing its address", () => {
  const ada = {name:"codex-01234567",label:"Ada",listening:true};
  assert.deepEqual(voiceHandoff("Switch to Ada.", [ada]), {agent:ada});
  assert.deepEqual(voiceHandoff("talk to ada", [ada]), {agent:ada});
  assert.ok(voiceHandoff("talk to ada", [{...ada,listening:false}]).error.includes("not listening"));
  assert.ok(voiceHandoff("talk to Ada", [ada,{...ada,name:"other"}]).error.includes("More than one"));
  assert.equal(voiceHandoff("Can you review this?", [ada]), null);
});
