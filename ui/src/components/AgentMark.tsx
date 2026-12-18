import { createContext, useContext } from "react";
import { Bot, Network, Server, Triangle } from "lucide-react";
import { agentTech, agentTechLabel, type AgentTech } from "@/lib/agentTech";

export const AgentTools = createContext<Record<string,string>>({});
const artwork: Partial<Record<AgentTech,string>> = {codex:"openai","claude-code":"claude","gemini-cli":"gemini","grok-bot":"grok","grok-build":"grok"};

export function AgentMark({agent = "", tech}: {agent?:string; tech?:AgentTech}) {
  const tools = useContext(AgentTools);
  const provider = tech || agentTech(agent, tools);
  const label = agentTechLabel(provider);
  const logo = provider && artwork[provider];
  const Icon = provider === "openrouter" ? Network : provider === "vercel" ? Triangle : provider === "local" ? Server : Bot;
  return <span className="agent-provider-mark" role="img" aria-label={label} title={label} data-tech={provider}>
    {logo ? <i aria-hidden="true" style={{maskImage:`url(/agents/${logo}.svg)`,WebkitMaskImage:`url(/agents/${logo}.svg)`}}/> : <Icon size="1em" aria-hidden="true"/>}
  </span>;
}
