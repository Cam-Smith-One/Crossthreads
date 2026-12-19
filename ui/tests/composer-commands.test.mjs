import test from "node:test";
import assert from "node:assert/strict";
import { parseSlash, slashSuggestions, impliedRecipient } from "../src/lib/composerCommands.ts";

const people = [
  { name: "claude-1a2b3c4d", label: "Claude" },
  { name: "codex-1a2b3c4d", label: "Codex" },
  { name: "bea-deadbeef@studio", label: "Béa" },
];

test("slash commands parse with and without a body", () => {
  assert.deepEqual(parseSlash("/factory Fix the login copy"), { name: "factory", rest: "Fix the login copy" });
  assert.deepEqual(parseSlash("/task"), { name: "task", rest: "" });
  assert.equal(parseSlash("/unknown thing"), null);
  assert.equal(parseSlash("Claude, /factory"), null);
  assert.deepEqual(slashSuggestions("/f").map(c => c.name), ["factory"]);
  assert.deepEqual(slashSuggestions("/factory now"), []);
});

test("a message that opens with a name goes to that agent", () => {
  assert.equal(impliedRecipient("Codex, run the tests", people)?.label, "Codex");
  assert.equal(impliedRecipient("codecs: run the tests", people)?.label, "Codex");
  assert.equal(impliedRecipient("hey Bea, review this", people)?.label, "Béa");
  assert.equal(impliedRecipient("@Claude what's the plan?", people)?.label, "Claude");
  assert.equal(impliedRecipient("Run the tests, please", people), null);
  assert.equal(impliedRecipient("Grok, anything?", people), null);
});
