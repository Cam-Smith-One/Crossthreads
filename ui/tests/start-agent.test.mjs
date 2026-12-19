import test from "node:test";
import assert from "node:assert/strict";
import { crewMemberFor } from "../src/lib/crewMember.ts";

const team = { room: "root:abc", id: "0123456789abcdef", lead: "claude",
  members: [{ tool: "claude-code", alias: "claude", name: "Claudy" }, { tool: "codex", alias: "codex", name: "Sam" }] };

test("finds the crew member behind a room agent", () => {
  const found = crewMemberFor(team, "root:abc", "codex-0123456789abcdef");
  assert.equal(found.member.name, "Sam");
  assert.equal(found.lead.name, "Claudy");
});

test("refuses agents from another room or run", () => {
  assert.equal(crewMemberFor(team, "root:other", "codex-0123456789abcdef"), null);
  assert.equal(crewMemberFor(team, "root:abc", "codex-ffffffffffffffff"), null);
  assert.equal(crewMemberFor(null, "root:abc", "codex-0123456789abcdef"), null);
});
