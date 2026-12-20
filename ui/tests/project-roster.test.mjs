import test from "node:test";
import assert from "node:assert/strict";
import { projectRoster } from "../src/lib/projectRoster.ts";

const row = (name, seen, listening = false) => ({name, seen, listening});

test("old factory and crew addresses collapse to their latest seat without changing live routes", () => {
  const agents = [
    row("béa-deadbeef", 1), row("béa-aabbccdd", 2),
    row("cody-deadbeef", 3), row("cody-aabbccdd", 4, true), row("cody-bbbbbbbb", 5, true),
    row("cody-deadbeef@laptop", 6), row("release-cody", 7),
  ];
  assert.deepEqual(projectRoster(agents).map(agent => agent.name), [
    "cody-bbbbbbbb", "cody-aabbccdd", "release-cody", "cody-deadbeef@laptop", "béa-aabbccdd",
  ]);
});

test("a known restart or an explicitly addressed historical route stays available", () => {
  const agents = [row("cody-deadbeef", 1), row("cody-aabbccdd", 2)];
  const preferred = new Set(["cody-deadbeef"]);
  assert.deepEqual(projectRoster(agents, preferred), [agents[0]]);
  agents[1].listening = true;
  assert.deepEqual(projectRoster(agents, preferred), [agents[1], agents[0]]);
});
