/** Slash commands the composer understands. Everything else is a message. */
export const SLASH_COMMANDS = [
  { name: "factory", hint: "Start a lead → worker → reviewer run from a brief" },
  { name: "task", hint: "Open a new task thread with a title" },
  { name: "goal", hint: "Insert a goal and acceptance criteria" },
  { name: "plan", hint: "Ask for a plan before implementing" },
  { name: "review", hint: "Ask for a review of the exact commit" },
] as const;
export type SlashName = typeof SLASH_COMMANDS[number]["name"];

export const SNIPPETS: Record<"goal" | "plan" | "review", string> = {
  goal: "Goal: \nAcceptance criteria: ",
  plan: "Plan the work, identify the files involved, and ask before implementing.",
  review: "Review the exact commit, run relevant checks, and report any blockers.",
};

/** "/factory Fix the login copy" → { name: "factory", rest: "Fix the login copy" }. */
export function parseSlash(draft: string): { name: SlashName; rest: string } | null {
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(draft.trimStart());
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (!SLASH_COMMANDS.some(c => c.name === name)) return null;
  return { name: name as SlashName, rest: (m[2] ?? "").trim() };
}

/** Commands to offer while typing "/fa…" at the start of an empty draft. */
export function slashSuggestions(draft: string) {
  const m = /^\/([a-z]*)$/i.exec(draft);
  if (!m) return [];
  return SLASH_COMMANDS.filter(c => c.name.startsWith(m[1].toLowerCase()));
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Common speech-to-text and typing slips for the built-in agent names. */
const SOUNDS_LIKE: Record<string, string> = {
  codecs: "codex", "code x": "codex", "codes": "codex", "kodex": "codex",
  cloud: "claude", clod: "claude", claud: "claude", clawed: "claude",
  grock: "grok", "gemini cli": "gemini",
};

/**
 * The agent a message opens by naming, like a meeting: "Codex, run the tests",
 * "@Béa review this", "hey Claude: what's the plan?". Matches the display name
 * or alias without accents or case, plus common slips ("codecs" → Codex).
 * Returns null unless exactly one agent fits.
 */
export function impliedRecipient<T extends { name: string; label: string }>(text: string, people: T[]): T | null {
  const m = /^\s*(?:(?:hey|hi|ok|okay)\s+)?@?([\p{L}\p{N}][\p{L}\p{N} _-]{0,30}?)\s*[,:]/u.exec(text) ?? /^\s*@([\p{L}\p{N}][\p{L}\p{N}_-]{0,30})\b/u.exec(text);
  if (!m) return null;
  const said = fold(m[1]);
  const wanted = SOUNDS_LIKE[said] ?? said;
  const hits = people.filter(p => {
    const names = [p.label, p.name, p.name.split("@")[0].replace(/-[a-f0-9]{8,32}$/, "")].map(fold);
    return names.includes(wanted) || names.some(n => n.split(" ")[0] === wanted);
  });
  return hits.length === 1 ? hits[0] : null;
}
