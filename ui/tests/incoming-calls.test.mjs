import assert from "node:assert/strict";
import test from "node:test";
import { pendingCalls } from "../src/lib/incomingCalls.ts";

test("a local launch approval takes precedence over a newer blocker", () => {
  const room = {
    room: "lab/tools", label: "Tools", asks_here: ["handoff"],
    tasks: [
      { id: "design", title: "Choose a layout", owner: "grok", status: "blocked", result: "Which layout?", updated: 2 },
      { id: "handoff", title: "Test the layout", created_by: "claude", status: "todo", launch_tool: "codex", updated: 1 },
    ],
  };
  const calls = pendingCalls([room]);
  assert.deepEqual(calls.map(call => call.caller), ["claude", "grok"]);
  assert.equal(calls[0].room, "lab/tools");
  assert.match(calls[0].reason, /codex/);
  assert.equal(calls[1].reason, "Which layout?");
  assert.deepEqual(pendingCalls([room]), calls);
});

test("resolving a blocker or answering a launch request removes the call", () => {
  const room = { room: "lab", tasks: [{ id: "ship", status: "blocked", updated: 9 }] };
  assert.equal(pendingCalls([room]).length, 1);
  room.tasks[0].status = "doing";
  assert.deepEqual(pendingCalls([room]), []);
  room.asks_here = ["ship"];
  assert.equal(pendingCalls([room]).length, 1);
  room.asks_here = [];
  assert.deepEqual(pendingCalls([room, { room: "old-room" }]), []);
});
