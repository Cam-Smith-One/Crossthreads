import { useEffect, useState } from "react";
import { GitBranch, ListFilter, MessageSquare, X } from "lucide-react";
import type { RoomTask } from "@/api";
import { rememberActiveThread } from "@/lib/projectNavigationPrefs";
import { workspaceLink } from "@/lib/workspace";

/** Open task conversations stay available while moving between briefs and diffs. */
export function ProjectThreads({ room, tasks, selected, browse }: {
  room: string; tasks: RoomTask[]; selected: string; browse: () => void;
}) {
  const storageKey = "ct-open-task-tabs:" + room;
  const [tabs, setTabs] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) || "[]");
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
    } catch { return []; }
  });
  useEffect(() => {
    rememberActiveThread(room, selected);
    if (selected) setTabs(current => current.includes(selected) ? current : [...current, selected]);
  }, [room, selected]);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(tabs)); } catch { /* Optional history. */ }
  }, [storageKey, tabs]);
  const project = "#/rooms/" + encodeURIComponent(room);
  return <nav className="project-open-tabs" aria-label="Open conversations">
    <a href={project} aria-current={!selected ? "page" : undefined}><MessageSquare size={14}/>Project chat</a>
    {tabs.map(id => {
      const task = tasks.find(t => t.id === id);
      if (!task) return null;
      return <div key={id} data-active={selected === id}>
        <a href={workspaceLink(room,id)} aria-current={selected === id ? "page" : undefined} title={task.title}><GitBranch size={13}/><span>{task.title}</span></a>
        <button type="button" title={"Close " + task.title} aria-label={"Close tab for " + task.title} onClick={() => {
          if (selected === id) window.location.hash = project;
          setTabs(current => current.filter(tab => tab !== id));
        }}><X size={12}/></button>
      </div>;
    })}
    <button onClick={browse} title="Browse project tasks" aria-label="Browse project tasks"><ListFilter size={16}/></button>
  </nav>;
}
