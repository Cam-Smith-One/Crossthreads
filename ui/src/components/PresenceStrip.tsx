// Who is in the room, at a glance: one avatar per agent with its provider mark,
// state (speaking, working, listening, away), claimed files and the provider's
// reported usage. Clicking an agent addresses your next message to it.
import * as React from "react";
import type { RoomView } from "@/api";
import { AgentMark, AgentTools } from "./AgentMark";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";
import { presence, type PresenceState } from "@/lib/presence";
import { agentTech } from "@/lib/agentTech";
import { useGlance } from "./UsageChip";
import { usagePercent } from "@/lib/usage";
import { StartAgentButton } from "./StartAgentButton";

const STATE_LABEL: Record<PresenceState, string> = { speaking: "Speaking", working: "Working", listening: "Listening", away: "Away" };

/** Ask the composer to address the next message to `name`. */
export function addressAgent(name: string) {
  window.dispatchEvent(new CustomEvent("ct-address", { detail: name }));
}

export function PresenceStrip({ room, label, onManage, canStart, onError, onStarted }: {
  room: RoomView;
  /** Offer to start agents that are away. */
  canStart?: boolean;
  onError?: (message: string) => void;
  onStarted?: (message: string) => void;
  label: (alias: string) => string;
  /** Opens the crew panel (to start or manage agents). */
  onManage?: () => void;
}) {
  const tools = React.useContext(AgentTools);
  const [speaking, setSpeaking] = React.useState("");
  React.useEffect(() => {
    const on = (e: Event) => setSpeaking((e as CustomEvent<string>).detail || "");
    window.addEventListener("ct-voice-speaking", on);
    return () => window.removeEventListener("ct-voice-speaking", on);
  }, []);
  const { glance } = useGlance();
  const people = presence(room, speaking);
  if (!people.length) return null;
  return <div className="presence-strip" role="list" aria-label="Agents in this project">
    {people.map(p => {
      const tool = agentTech(p.name, tools);
      const quota = glance?.providers.find(u => u.tool === tool)?.quota;
      const pct = quota ? usagePercent(quota) : null;
      return <React.Fragment key={p.name}><Tooltip><TooltipTrigger asChild>
        <button type="button" role="listitem" className="presence-agent" data-state={p.state}
          aria-label={`${label(p.name)}, ${STATE_LABEL[p.state].toLowerCase()}. Address your next message to ${label(p.name)}`}
          onClick={() => addressAgent(p.name)}>
          <span className="presence-avatar"><AgentMark agent={p.name} /><i className="presence-dot" aria-hidden /></span>
          <span className="presence-name">{label(p.name)}</span>
          {p.state !== "listening" && <small>{p.state === "away" ? "away" : STATE_LABEL[p.state].toLowerCase()}</small>}
          {p.claims.length > 0 && <small className="presence-claims">{p.claims.length} file{p.claims.length === 1 ? "" : "s"}</small>}
          {pct !== null && pct >= 70 && <small className="presence-quota" data-high={pct >= 90 || undefined}>{pct}%</small>}
        </button>
      </TooltipTrigger><TooltipContent side="bottom" className="max-w-xs text-xs">
        <p className="font-medium">{label(p.name)} · {STATE_LABEL[p.state]}</p>
        {p.task && <p>Working on: {p.task}</p>}
        {p.state === "away" && <p>Last seen {p.seenLabel}. It isn’t reading the room, so messages wait until it’s started again.</p>}
        {p.claims.length > 0 && <p>Editing: {p.claims.map(c => c.split("/").pop()).join(", ")}</p>}
        {pct !== null && <p>Provider usage: {pct}%</p>}
        <p className="text-muted-foreground">Click to address your next message.</p>
      </TooltipContent></Tooltip>
      {canStart && p.state === "away" && <StartAgentButton room={room.room} agent={p.name} name={label(p.name)} className="presence-start" onError={onError} onStarted={onStarted} />}
      </React.Fragment>;
    })}
    {onManage && <button type="button" className="presence-manage" onClick={onManage}>Crew</button>}
  </div>;
}
