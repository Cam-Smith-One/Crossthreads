import { useEffect, useState } from "react";
import type { RoomView } from "@/api";
import { projectRoster } from "@/lib/projectRoster";
import { restartableAgents } from "@/lib/startAgent";
import { AgentMark } from "./AgentMark";
import { RoomAgentNames } from "./RoomAgentNames";
import { StartAgentButton } from "./StartAgentButton";

export function ProjectParticipants({ room, label, canStart, onError, onStarted }: {
  room: RoomView;
  label: (alias: string) => string;
  canStart: boolean;
  onError: (message: string) => void;
  onStarted: () => void;
}) {
  const [restartable, setRestartable] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!canStart) return;
    let active = true;
    const refresh = () => {
      restartableAgents(room.room)
        .then(agents => { if (active) setRestartable(agents); })
        .catch(() => { if (active) setRestartable(new Set()); });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [room.room, canStart]);

  const agents = projectRoster(room.agents, restartable);
  const nameCounts = new Map<string, number>();
  for (const agent of agents) {
    const name = label(agent.name).toLowerCase();
    nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
  }
  return <section aria-label="Project participants">
    <h3 className="mb-2 text-sm font-semibold">Participants</h3>
    {!agents.length && <p className="text-xs text-muted-foreground">Use Connect agents to add your first teammate.</p>}
    <ul className="divide-y">
      {agents.map(agent => {
        const name = label(agent.name);
        return <li key={agent.name} className="flex items-center gap-2 py-2 text-sm">
          <AgentMark agent={agent.name}/>
          <span className="min-w-0 flex-1">
            <strong className="block truncate" title={name}>{name}</strong>
            <span className="block break-all text-xs text-muted-foreground">
              {agent.listening ? "Listening" : "Away"}{(nameCounts.get(name.toLowerCase()) || 0) > 1 && " · " + agent.name}
            </span>
          </span>
          {canStart && !agent.listening && restartable.has(agent.name) && <StartAgentButton room={room.room} agent={agent.name} name={name} onError={onError} onStarted={onStarted}/>}
        </li>;
      })}
    </ul>
    {agents.length > 0 && <RoomAgentNames room={room.room} agents={agents.map(agent => ({name:agent.name,label:label(agent.name)}))}/>}
  </section>;
}
