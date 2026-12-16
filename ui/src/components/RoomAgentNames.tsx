import { AgentMark } from "@/components/AgentMark";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { getProjectAgentNames, saveProjectAgentNames, useProjectAgentName } from "@/lib/projectAgents";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./ui/dialog";

export function RoomAgentNames({ room, agents }: {room: string; agents: {name: string; label: string}[]}) {
  const label = useProjectAgentName(room);
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<Record<string,string>>({});
  const [draft, setDraft] = useState<Record<string,string>>({});
  return <Dialog open={open} onOpenChange={next => {
    if (next) { setInitial(getProjectAgentNames(room)); setDraft({}); }
    setOpen(next);
  }}>
    <DialogTrigger asChild><Button type="button" variant="ghost" size="sm"><Pencil />Edit agent names</Button></DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Agent names</DialogTitle><DialogDescription>These names appear in this room and its voice conversations on this browser.</DialogDescription></DialogHeader>
      <form className="space-y-3" onSubmit={e => {e.preventDefault(); e.stopPropagation(); saveProjectAgentNames(room, draft); setOpen(false);}}>
        <div className="max-h-[55vh] space-y-3 overflow-y-auto">
          {agents.map(agent => <label key={agent.name} className="desk-field">
            <span><AgentMark agent={agent.name}/> {label(agent.name, agent.label)} <code className="break-all text-xs font-normal text-muted-foreground">{agent.name}</code></span>
            <Input maxLength={120} placeholder={agent.label} value={draft[agent.name.toLowerCase()] ?? initial[agent.name.toLowerCase()] ?? ""}
              onChange={e => setDraft(previous => ({...previous,[agent.name.toLowerCase()]:e.target.value}))} />
          </label>)}
        </div>
        <Button type="submit">Save names</Button>
      </form>
    </DialogContent>
  </Dialog>;
}
