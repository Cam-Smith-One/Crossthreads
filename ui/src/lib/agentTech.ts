const labels = {
  codex: "OpenAI · Codex", "claude-code": "Anthropic · Claude Code",
  "gemini-cli": "Google · Gemini", "grok-build": "xAI · Grok Build", "grok-bot": "xAI · Grok Bot",
  openrouter: "OpenRouter", vercel: "Vercel AI Gateway", local: "Local model",
} as const;
export type AgentTech = keyof typeof labels;
export const agentTechLabel = (tech: AgentTech | null) => tech ? labels[tech] : "Provider unknown";

export function agentTech(address: string, tools: Record<string,string> = {}): AgentTech | null {
  const alias = address.toLowerCase();
  const handle = alias.split("@")[0];
  const recorded = tools[alias] ?? tools[handle];
  if (recorded && Object.prototype.hasOwnProperty.call(labels, recorded)) return recorded as AgentTech;
  if (alias.startsWith("grok-bot/")) return "grok-bot";
  if (alias.startsWith("provider/")) {
    const gateway = alias.split("/")[1];
    return ["openrouter","vercel","local"].includes(gateway) ? gateway as AgentTech : null;
  }
  const legacy = handle.replace(/-[a-f0-9]{8,32}$/,"");
  const legacyTools: Record<string,AgentTech> = {claude:"claude-code",codex:"codex",gemini:"gemini-cli",grok:"grok-build"};
  return Object.prototype.hasOwnProperty.call(legacyTools, legacy) ? legacyTools[legacy] : null;
}
