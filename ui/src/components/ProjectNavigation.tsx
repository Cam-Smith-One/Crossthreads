import { useProjectExpansion, setProjectExpanded, useLastActiveThreads } from "@/lib/projectNavigationPrefs";
import { workspaceLink } from "@/lib/workspace";
import { ChevronDown, ChevronRight, FolderGit2, GitBranch } from "lucide-react";
import type { RoomView } from "@/api";

export function ProjectNavigation({ rooms, close }: { rooms: RoomView[]; close: () => void }) {
  const expanded = useProjectExpansion();
  const recent = useLastActiveThreads();
  const projects = rooms.filter(r => r.room.includes("/") || /^(root|path):/.test(r.room));
  if (!projects.length) return null;
  return <details open className="ct-project-list">
    <summary>Projects</summary>
    {projects.map(project => {
      const href = "#/rooms/" + encodeURIComponent(project.room);
      const hash = window.location.hash;
      const current = hash === href || hash.startsWith(href + "?");
      const show = expanded[project.room] ? expanded[project.room] === "open" : current;
      const tasks = [...(project.tasks ?? [])].sort((a,b)=>b.updated-a.updated);
      const last = tasks.find(task => task.id === recent[project.room]);
      const target = last ? workspaceLink(project.room,last.id) : href;
      return <div key={project.room}>
        <div className="flex min-w-0 items-center">
          <a className="min-w-0 flex-1" href={target} title={project.room} onClick={close}><FolderGit2 size={15} /><span>{project.label}</span></a>
          {tasks.length > 0 && <button className="rounded p-1.5 hover:bg-muted" aria-expanded={show}
            aria-label={(show ? "Hide" : "Show") + " workspaces for " + project.label}
            onClick={() => setProjectExpanded(project.room,!show)}>{show ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}</button>}
        </div>
        {show && tasks.length > 0 && <div className="ml-3 border-l pl-1">
          {tasks.map(task => {
            const target = href + "?task=" + encodeURIComponent(task.id);
            const active = current && new URLSearchParams(hash.split("?")[1]).get("task") === task.id;
            return <a key={task.id} href={target} onClick={close} aria-current={active ? "page" : undefined}
              className={active ? "bg-muted font-medium" : ""} title={[task.title,task.branch,task.status].filter(Boolean).join(" · ")}>
              <GitBranch size={13}/><span>{task.title}</span>
              <span aria-label={task.status} className={"size-1.5 shrink-0 rounded-full " + ({todo:"bg-muted-foreground/40",doing:"bg-primary",done:"bg-success",blocked:"bg-warning",cancelled:"bg-muted-foreground/20"}[task.status])}/>
            </a>;
          })}
        </div>}
      </div>;
    })}
  </details>;
}
