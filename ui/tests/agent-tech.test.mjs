import test from "node:test";
import assert from "node:assert/strict";
import { agentTech } from "../src/lib/agentTech.ts";

test("technology follows the actual launcher through renames, including an independent reviewer", () => {
  const roster = {"béa-deadbeef":"claude-code","claude-12345678":"codex"};
  assert.equal(agentTech("béa-deadbeef@studio",roster),"claude-code");
  assert.equal(agentTech("claude-12345678",roster),"codex");
  assert.equal(agentTech("codex-01234567"),"codex");
  assert.equal(agentTech("Béa"),null);
  assert.equal(agentTech("provider/openrouter/openai/gpt"),"openrouter");
  assert.equal(agentTech("grok-bot/nightly"),"grok-bot");
});
