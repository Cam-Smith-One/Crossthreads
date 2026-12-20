import test from "node:test";
import assert from "node:assert/strict";
import { usagePercent, usageTone, resetLabel, toolShortName } from "../src/lib/usage.ts";

test("usage percent is bounded and never invents a limit", () => {
  assert.equal(usagePercent({ used: 31, limit: 50 }), 62);
  assert.equal(usagePercent({ used: 5, limit: 0 }), 0);
  assert.equal(usagePercent({ used: -1, limit: 10 }), 0);
  assert.equal(usageTone(95), "high");
  assert.equal(usageTone(72), "warn");
  assert.equal(usageTone(10), "ok");
});

test("reset labels count down in minutes, hours and days", () => {
  const now = Date.parse("2026-12-18T10:00:00Z");
  assert.equal(resetLabel("2026-12-18T10:45:00Z", now), "resets in 45m");
  assert.equal(resetLabel("2026-12-18T12:15:00Z", now), "resets in 2h 15m");
  assert.equal(resetLabel("2026-12-21T10:00:00Z", now), "resets in 3d");
  assert.equal(resetLabel("2026-12-18T09:00:00Z", now), "reset");
  assert.equal(resetLabel("soon", now), "reset time unknown");
  assert.equal(toolShortName("claude-code"), "Claude Code");
  assert.equal(toolShortName("other"), "other");
});
