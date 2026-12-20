import type { QuotaWindow } from "../api";

/** Percent of a quota window used, rounded, never negative. A zero limit reads as unknown (0). */
export function usagePercent(q: Pick<QuotaWindow, "used" | "limit">): number {
  if (!(q.limit > 0) || !Number.isFinite(q.used)) return 0;
  return Math.max(0, Math.round((q.used / q.limit) * 100));
}

export function usageTone(pct: number): "ok" | "warn" | "high" {
  return pct >= 90 ? "high" : pct >= 70 ? "warn" : "ok";
}

/** "resets in 2h 15m" / "resets in 3d" / "reset". */
export function resetLabel(resetsAt: string, now = Date.now()): string {
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at)) return "reset time unknown";
  const mins = Math.round((at - now) / 60_000);
  if (mins <= 0) return "reset";
  if (mins < 60) return `resets in ${mins}m`;
  if (mins < 48 * 60) return `resets in ${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ""}`;
  return `resets in ${Math.round(mins / 1440)}d`;
}

const SHORT: Record<string, string> = {
  "claude-code": "Claude Code", codex: "Codex", "gemini-cli": "Gemini", "grok-build": "Grok", cursor: "Cursor",
  cline: "Cline", copilot: "Copilot", windsurf: "Windsurf", aider: "Aider", antigravity: "Antigravity",
};
export const toolShortName = (tool: string) => SHORT[tool] ?? tool;
