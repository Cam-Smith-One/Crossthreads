// The one full-height sidebar, in the shape of bb's navigation: search and a new
// task at the top, then each project with its threads (project chat and task
// threads) nested under it, then the other places, then a footer with
// settings, theme and provider usage.
import * as React from "react";
import { Activity, BarChart3, ChevronRight, FolderGit2, Laptop, MessagesSquare, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Sun, X } from "lucide-react";
import type { RoomView } from "@/api";
import { ProjectCrew } from "./ProjectCrew";
import { UsageChip } from "./UsageChip";
import { isRepositoryProject, workspaceLink } from "@/lib/workspace";
import { sidebarTasks, type SidebarRoute } from "@/lib/sidebar";
import { cn } from "@/lib/utils";

export function AppSidebar({
  rooms, route, phone, compact, drawer, theme, setupLeft, weeklyUnseen, onToggleTheme, onToggleCompact, onClose,
}: {
  rooms: RoomView[] | null;
  route: SidebarRoute;
  phone: boolean;
  compact: boolean;
  drawer?: boolean;
  theme: string;
  setupLeft: number;
  weeklyUnseen: boolean;
  onToggleTheme: () => void;
  onToggleCompact?: () => void;
  onClose?: () => void;
}) {
  const projects = (rooms ?? []).filter(r => isRepositoryProject(r.room) || r.room === route.room);
  const [open, setOpen] = React.useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem("ct-sidebar-open") || "{}"); } catch { return {}; }
  });
  function toggle(room: string, next: boolean) {
    setOpen(o => {
      const n = { ...o, [room]: next };
      try { localStorage.setItem("ct-sidebar-open", JSON.stringify(n)); } catch { /* Optional. */ }
      return n;
    });
  }
  const [showAll, setShowAll] = React.useState<Record<string, boolean>>({});
  const close = () => onClose?.();
  const currentProject = route.page === "rooms" ? route.room : undefined;
  const newTask = currentProject ?? projects[0]?.room;
  const place = (page: string, href: string, icon: React.ReactNode, label: string, extra?: React.ReactNode) =>
    <a href={href} onClick={close} className="ct-side-item" aria-current={route.page === page ? "page" : undefined} title={compact ? label : undefined}>
      <span className="ct-side-icon">{icon}{compact && extra && <i className="ct-nav-indicator" />}</span>
      {!compact && <><span className="ct-side-label">{label}</span>{extra}</>}
    </a>;

  return <div className="ct-sidebar" data-compact={compact}>
    <div className="ct-sidebar-head">
      <a href="#/rooms" className="ct-brand" onClick={close} aria-label="Crossthreads projects">
        <img src="/mark.png" alt="" width="22" height="22" />{!compact && <span>Crossthreads</span>}
      </a>
      {drawer ? <button type="button" className="ct-icon-button" onClick={close} aria-label="Close menu"><X size={16} /></button>
        : onToggleCompact && <button type="button" className="ct-icon-button" onClick={onToggleCompact}
          aria-label={compact ? "Expand sidebar" : "Collapse sidebar"} title={compact ? "Expand sidebar" : "Collapse sidebar"} aria-controls="workspace-navigation" aria-expanded={!compact}>
          {compact ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</button>}
    </div>
    <div className="ct-sidebar-actions">
      {newTask && !phone && <a className="ct-side-item ct-side-primary" href={"#/rooms/" + encodeURIComponent(newTask) + "?compose=task"} onClick={close} title={compact ? "New task" : undefined}>
        <span className="ct-side-icon"><Plus /></span>{!compact && <span className="ct-side-label">New task</span>}</a>}
      <a className="ct-side-item" href="#/search" onClick={close} aria-current={route.page === "search" ? "page" : undefined} title={compact ? "Search (/)" : undefined}>
        <span className="ct-side-icon"><Search /></span>{!compact && <><span className="ct-side-label">Search</span><kbd>/</kbd></>}</a>
    </div>

    <nav className="ct-sidebar-scroll scrollbar-thin" aria-label={drawer ? "Workspace menu" : "Workspace navigation"}>
      {!compact && <div className="ct-side-section"><span>Projects</span>{!phone && <ProjectCrew newProject />}</div>}
      {rooms === null && !compact && <p className="ct-side-note">Loading projects…</p>}
      {rooms && !projects.length && !compact && <p className="ct-side-note">No projects yet. Connect a folder to start.</p>}
      <ul className="ct-project-tree">
        {projects.map(p => {
          const href = "#/rooms/" + encodeURIComponent(p.room);
          const expanded = !compact && (open[p.room] ?? p.room === currentProject);
          const listening = p.agents.some(a => a.listening);
          const { tasks, hidden } = sidebarTasks(p, showAll[p.room]);
          const here = p.room === currentProject;
          return <li key={p.room}>
            <div className="ct-project-row" data-current={here || undefined}>
              {!compact && <button type="button" className="ct-tree-toggle" aria-expanded={expanded} aria-label={(expanded ? "Collapse " : "Expand ") + p.label}
                onClick={() => toggle(p.room, !expanded)}><ChevronRight size={13} /></button>}
              <a href={href} onClick={close} title={p.room} className="ct-side-item" aria-current={here && !route.task ? "page" : undefined}>
                <span className="ct-side-icon"><FolderGit2 />{listening && <i className="ct-nav-indicator" />}</span>
                {!compact && <span className="ct-side-label">{p.label}</span>}
              </a>
            </div>
            {expanded && <ul className="ct-thread-list" aria-label={p.label + " threads"}>
              <li><a href={href} onClick={close} className="ct-thread-row" aria-current={here && !route.task ? "page" : undefined}>
                <MessagesSquare size={14} aria-hidden /><span>Project chat</span>{p.messages > 0 && <small>{p.messages}</small>}</a></li>
              {tasks.map(t => <li key={t.id}><a href={workspaceLink(p.room, t.id)} onClick={close} className="ct-thread-row"
                aria-current={here && route.task === t.id ? "page" : undefined} title={t.title}>
                <span className="project-task-dot" data-status={(p.asks_here ?? []).includes(t.id) ? "blocked" : t.status} aria-label={t.status} />
                <span>{t.title}</span></a></li>)}
              {hidden > 0 && <li><button type="button" className="ct-thread-more" onClick={() => setShowAll(s => ({ ...s, [p.room]: true }))}>Show {hidden} more</button></li>}
            </ul>}
          </li>;
        })}
      </ul>
      <div className="ct-side-places">
        {!compact && <div className="ct-side-section"><span>Places</span></div>}
        {place("threads", "#/threads", <Activity />, "Activity")}
        {!phone && place("insights", "#/insights", <BarChart3 />, "Insights", weeklyUnseen ? <span className="ct-dot" title="New weekly review" /> : null)}
        {!phone && place("devices", "#/devices", <Laptop />, "Devices")}
      </div>
    </nav>

    <footer className="ct-sidebar-foot">
      {!phone && place("settings", "#/settings", <Settings />, "Settings", setupLeft > 0 ? <span className="ct-count">{setupLeft}</span> : null)}
      <div className={cn("ct-foot-row", compact && "ct-foot-stack")}>
        {!phone && <UsageChip compact={compact} />}
        <button type="button" className="ct-icon-button" onClick={onToggleTheme} aria-label={theme === "dark" ? "Use light mode" : "Use dark mode"}
          title={theme === "dark" ? "Use light mode" : "Use dark mode"}>{theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}</button>
      </div>
    </footer>
  </div>;
}
