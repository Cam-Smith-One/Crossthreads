import { FolderGit2 } from "lucide-react";
import type { RoomView } from "@/api";
import { isRepositoryProject } from "@/lib/workspace";

export function ProjectNavigation({ rooms, close }: { rooms: RoomView[]; close: () => void }) {
  const projects = rooms.filter(room => isRepositoryProject(room.room));
  if (!projects.length) return null;

  return <nav className="ct-project-list" aria-label="Your projects">
    {projects.map(project => {
      const href = "#/rooms/" + encodeURIComponent(project.room);
      const selected = location.hash === href || location.hash.startsWith(href + "?");
      return <a key={project.room} href={href} aria-current={selected ? "location" : undefined}
        title={project.room} onClick={close}><FolderGit2 size={14}/><span>{project.label}</span></a>;
    })}
  </nav>;
}
