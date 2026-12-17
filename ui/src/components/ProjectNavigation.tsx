import { ChevronDown, ChevronRight, FolderGit2, MessageSquare } from "lucide-react";
import type { RoomView } from "@/api";
import { setProjectExpanded, useProjectExpansion, useLastActiveThreads } from "@/lib/projectNavigationPrefs";
import { isRepositoryProject, workspaceLink } from "@/lib/workspace";

export function ProjectNavigation({ rooms, close }: { rooms: RoomView[]; close: () => void }) {
  const expanded = useProjectExpansion();
  const recent = useLastActiveThreads();
  const projects = rooms.filter(r => isRepositoryProject(r.room));
  if (!projects.length) return null;

  return <nav className="ct-project-list" aria-label="Your projects">
    {projects.map(project => {
      const href = "#/rooms/" + encodeURIComponent(project.room);
      const hash = window.location.hash;
      const selected = hash === href || hash.startsWith(href + "?");
      const previous = project.tasks?.find(task => task.id === recent[project.room]);
      const showChats = expanded[project.room] === "open";
      const tasks = project.tasks ?? [];
      return <div key={project.room}>
        <div className="flex min-w-0 items-center">
          <a className="min-w-0 flex-1" href={previous ? workspaceLink(project.room, previous.id) : href}
            aria-current={selected ? "location" : undefined} title={project.room} onClick={close}>
            <FolderGit2 size={14} /><span>{project.label}</span>
          </a>
          {tasks.length > 0 && <button className="shrink-0 rounded p-1.5 hover:bg-muted" aria-expanded={showChats}
            aria-label={(showChats ? "Hide" : "Show") + " chats in " + project.label} onClick={() => setProjectExpanded(project.room, !showChats)}>
            {showChats ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}
          </button>}
        </div>
        {showChats && <div className="ml-2 border-l pl-1">
          {[...tasks].sort((a,b) => b.updated - a.updated).map(task => {
            const target = workspaceLink(project.room,task.id);
            return <a key={task.id} href={target} aria-current={hash === target ? "page" : undefined} onClick={close} title={task.title}>
              <MessageSquare size={12}/><span>{task.title}</span>
            </a>;
          })}
        </div>}
      </div>;
    })}
  </nav>;
}
