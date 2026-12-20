// One slim top bar on every page: menu (phone), project switcher, global search
// ("/" focuses it from anywhere) and this device. Page actions live in each
// page's own header, not here.
import * as React from "react";
import { FolderGit2, Laptop, Menu, Search } from "lucide-react";
import type { RoomView } from "@/api";
import { Picker } from "./Picker";
import { searchEverywhere } from "@/pages/Search";
import { isRepositoryProject } from "@/lib/workspace";

export function TopBar({ rooms, room, place, device, onMenu, menuOpen }: {
  rooms: RoomView[] | null;
  /** The project in view, if any. */
  room?: string;
  /** Name of the page in view, when it isn't a project. */
  place: string;
  device?: string;
  onMenu: () => void;
  menuOpen: boolean;
}) {
  const [q, setQ] = React.useState("");
  const box = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (window.location.hash.startsWith("#/search")) return; // Search has its own box.
      if (document.querySelector('dialog[open], [role="dialog"]') ||
        (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,select")))) return;
      e.preventDefault();
      box.current?.focus();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const projects = (rooms ?? []).filter(r => isRepositoryProject(r.room) || r.room === room);
  const current = projects.find(r => r.room === room);
  return <header className="ct-topbar">
    <button type="button" className="ct-icon-button md:hidden" onClick={onMenu} aria-label="Open navigation menu"
      aria-expanded={menuOpen} aria-controls="mobile-navigation"><Menu size={17} /></button>
    {current ? <Picker label="Switch project" value={room ?? ""} className="ct-project-switch" filter={projects.length > 7}
      onChange={next => { window.location.hash = "#/rooms/" + encodeURIComponent(next); }}
      options={projects.map(p => ({ value: p.room, label: p.label, detail: p.agents.some(a => a.listening) ? "Agents listening" : p.room, icon: <FolderGit2 size={14} /> }))}>
      <FolderGit2 size={15} aria-hidden /><span className="truncate">{current.label}</span>
    </Picker> : <span className="ct-topbar-place">{place}</span>}
    {current && place !== current.label && <span className="ct-topbar-crumb">{place}</span>}
    <form role="search" className="ct-topbar-search" onSubmit={e => { e.preventDefault(); if (q.trim()) { searchEverywhere(q.trim()); setQ(""); box.current?.blur(); } }}>
      <Search size={15} aria-hidden />
      <input ref={box} value={q} onChange={e => setQ(e.target.value)} type="search" aria-label="Search all your sessions and projects" placeholder="Search everything" />
      <kbd aria-hidden>/</kbd>
    </form>
    {device && <span className="ct-device" title="This device"><Laptop size={14} aria-hidden />{device}</span>}
  </header>;
}
