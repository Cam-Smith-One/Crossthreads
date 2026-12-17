import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Activity,
  FolderGit2,
  Laptop,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search as SearchIcon,
  Settings as SettingsIcon,
  Sun,
  Users,
  X,
} from "lucide-react";
import {
  getDevices,
  getSession,
  getSetupStatus,
  getStatus,
  getThreads,
  getWeeklyReview,
  SignInRequiredError,
  UnpairedError,
  type RoomView,
  type Device,
  type Session,
  type SetupStatus,
  type Status,
  type ThreadSummary,
} from "./api";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip";
import { ThreadSheet } from "@/components/ThreadSheet";
import { NewThreadDialog } from "@/components/NewThreadDialog";
import { TranscriptSheet } from "@/components/TranscriptSheet";
import { ProjectNavigation } from "@/components/ProjectNavigation";
import { HomePage } from "@/pages/Home";
import { DevicesPage } from "@/pages/Devices";
import { SearchPage } from "@/pages/Search";
import { InsightsPage } from "@/pages/Insights";
import { SettingsPage, SetupNudge, setupSteps, staleClientRecently } from "@/pages/Settings";
import { RoomsPage } from "@/pages/Rooms";
import { PairPhone } from "./Phone";
import { SignIn } from "./SignIn";
import { cn } from "@/lib/utils";

/** The app's places, each with its own address (#/search, …). */
type Page = "threads" | "rooms" | "search" | "insights" | "devices" | "settings";
const PAGES: Page[] = ["threads", "rooms", "search", "insights", "devices", "settings"];
type InsightsTab = "overview" | "weekly" | "themes" | "analyses";
type SettingsTab = "start" | "models" | "voices" | "index" | "help";

interface Toast {
  id: number;
  text: string;
  error?: boolean;
}

export function App() {
  const [page, setPage] = useState<Page>("rooms");
  const [sub, setSub] = useState<string>("");
  const [status, setStatus] = useState<Status | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [unpaired, setUnpaired] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || "dark");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [boardKey, setBoardKey] = useState(0);
  const [openThread, setOpenThread] = useState<ThreadSummary | { id: string; device?: string | null } | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [transcript, setTranscript] = useState<{ id: string; device?: string | null } | null>(null);
  const [newThread, setNewThread] = useState(false);
  const [rooms, setRooms] = useState<RoomView[] | null>(null);
  const [roomsListening, setRoomsListening] = useState(false);
  const [agentAsks, setAgentAsks] = useState(0);
  const [weeklyUnseen, setWeeklyUnseen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem("ct-nav-expanded") === "false"; } catch { return false; }
  });
  const [navOpen, setNavOpen] = useState(false);
  const menuDialog = useRef<HTMLDialogElement>(null);
  const [railHovered, setRailHovered] = useState(false);
  const compactRail = collapsed && !railHovered;
  useEffect(() => {
    const dialog = menuDialog.current;
    if (!navOpen || !dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = () => { if (desktop.matches) setNavOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => {
      desktop.removeEventListener("change", closeOnDesktop);
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [navOpen]);
  const [nudgeDismissed, setNudgeDismissed] = useState(() => {
    try {
      return localStorage.getItem("ct-setup-nudge") === "dismissed";
    } catch {
      return false;
    }
  });
  const phone = !!session?.phone;
  const localDevice = devices.find((d) => d.local)?.name;

  const toast = useCallback((text: string, error = false) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, error }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 8000 : 4000);
  }, []);
  const onError = useCallback((m: string) => toast(m.replace(/^Error:\s*/, ""), true), [toast]);
  const onToast = useCallback((m: string) => toast(m), [toast]);

  const refreshSetup = useCallback(() => {
    getSetupStatus().then(setSetup).catch(() => {});
  }, []);

  useEffect(() => {
    if (window.location.pathname === "/login" || window.location.pathname === "/pair") return;
    getSession()
      .then(setSession)
      .catch((e) => {
        if (e instanceof UnpairedError) setUnpaired(true);
        if (e instanceof SignInRequiredError) setSignedOut(true);
      });
    getStatus().then(setStatus).catch(() => {});
    getDevices()
      .then((d) => setDevices(d.devices))
      .catch(() => {});
    getWeeklyReview(false)
      .then((r) => {
        let seen = "";
        try {
          seen = localStorage.getItem("ct-weekly-seen") ?? "";
        } catch {
          /* ignore */
        }
        if (r.generated_at && r.generated_at !== seen && !r.markdown.startsWith("No sessions")) setWeeklyUnseen(true);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!phone) refreshSetup();
  }, [phone, refreshSetup]);

  // Follow the address: #/threads, #/search[/ask], #/insights/<tab>, …
  const route = useCallback(() => {
    const [p, s] = window.location.hash.replace(/^#\/?/, "").split("/");
    let next: Page = PAGES.includes(p as Page) ? (p as Page) : "rooms";
    if (next === "settings" && (s === "devices" || s === "phone")) next = "devices";
    if (phone && (next === "insights" || next === "settings" || next === "devices")) next = "rooms";
    setPage(next);
    setSub(s ?? "");
    setNavOpen(false);
    if (next === "insights" && s === "weekly") {
      setWeeklyUnseen(false);
    }
    document.querySelector("main")?.scrollTo({ top: 0 });
  }, [phone]);
  useEffect(() => {
    route();
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, [route]);
  const go = useCallback((p: string, s?: string) => {
    const hash = `#/${p}${s ? `/${s}` : ""}`;
    if (window.location.hash !== hash) window.location.hash = hash;
  }, []);

  // The thread list, shared with the thread panel (merge choices).
  useEffect(() => {
    getThreads()
      .then((r) => setThreads(r.threads))
      .catch(() => {});
  }, [boardKey, openThread]);

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("ct-theme", next);
    } catch {
      /* ignore */
    }
  }

  function toggleRail() {
    setRailHovered(false);
    setCollapsed(!collapsed);
    try { localStorage.setItem("ct-nav-expanded", String(collapsed)); } catch { /* Storage is optional. */ }
  }

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey || page === "search") return;
      if (document.querySelector('dialog[open], [role="dialog"]') || (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("input,textarea,select")))) return;
      e.preventDefault();
      go("search");
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [go, page]);

  const setupLeft = setup ? setupSteps(setup, status?.conversations ?? 0, () => {}, () => {}).essentials.filter((s) => !s.done).length : 0;

  if (signedOut || window.location.pathname === "/login") return <SignIn />;
  if (unpaired || window.location.pathname === "/pair") return <PairPhone />;

  const nav: [Page, React.ReactNode, string, React.ReactNode?][] = [
    ["rooms", <FolderGit2 key="r" />, "Projects", roomsListening ? <Dot live /> : null],
    ["threads", <Activity key="h" />, "Activity"],
    ["search", <SearchIcon key="s" />, "Search", null],
    ...(phone
      ? []
      : ([
          ["devices", <Laptop key="d" />, "Devices"],
          ["settings", <SettingsIcon key="g" />, "Settings", setupLeft > 0 ? <Count n={setupLeft} /> : null],
        ] as [Page, React.ReactNode, string, React.ReactNode?][])),
  ];
  const active = (p: Page) => page === p || (p === "search" && page === "insights" && sub !== "weekly");
  const themeLabel = theme === "dark" ? "Use light mode" : "Use dark mode";
  const place = page === "insights" ? "Insights" : nav.find(([p]) => p === page)?.[2] ?? "Projects";

  function sidebar(compact: boolean, drawer = false) {
    const links = [...nav, ...(!phone ? [["insights", <Bell key="weekly" />, "Weekly review", weeklyUnseen && <Dot />] as typeof nav[number]] : [])];
    return <div className="ct-navigation" data-compact={compact}>
      <a href="#/rooms" onClick={() => drawer && setNavOpen(false)} className="ct-brand" aria-label="Crossthreads projects">
        <img src="/mark.png" alt="" width="31" height="31" />
        {!compact && <span>Crossthreads</span>}
      </a>
      <nav className="ct-rail" aria-label={drawer ? "Workspace menu" : "Workspace navigation"}>
        {links.map(([p, icon, label, extra]) => {
          const current = p === "insights" ? page === p && sub === "weekly" : active(p);
          const link = <a onClick={() => { if (drawer) setNavOpen(false); }} href={p === "insights" ? "#/insights/weekly" : `#/${p}`} aria-label={label}
            aria-current={current ? "page" : undefined} className={cn("ct-nav-item", p === "insights" && "ct-nav-divider")}>
            <span className="ct-nav-icon">{icon}{compact && extra && <i className="ct-nav-indicator" />}</span>
            {!compact && <><span className="ct-nav-label">{label}</span>{extra}</>}
          </a>;
          return <div key={p}><Tooltip><TooltipTrigger asChild>{link}</TooltipTrigger>
            {compact && <TooltipContent side="right">{label}</TooltipContent>}
          </Tooltip>
            {p === "rooms" && !compact && rooms && <ProjectNavigation rooms={rooms} close={() => { if (drawer) setNavOpen(false); }} />}
          </div>;
        })}
        <div className="ct-rail-controls">
          <button type="button" onClick={toggleTheme} className="ct-nav-item" aria-label={themeLabel} title={themeLabel}>
            <span className="ct-nav-icon">{theme === "dark" ? <Sun /> : <Moon />}</span>
            {!compact && <span className="ct-nav-label">{theme === "dark" ? "Light mode" : "Dark mode"}</span>}
          </button>
          {drawer && <button type="button" className="ct-nav-item" onClick={() => setNavOpen(false)}>
            <span className="ct-nav-icon"><PanelLeftClose /></span>Close menu
          </button>}
        </div>
      </nav>
    </div>;
  }

  const nudges = (
    <>
      {agentAsks > 0 && (
        <a
          href="#/rooms"
          className="flex items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 text-sm hover:bg-primary/10"
        >
          <Users className="h-4 w-4 text-primary" />
          <span className="flex-1">
            {agentAsks === 1
              ? "An agent asked to start another agent on this computer."
              : `${agentAsks} requests to start agents on this computer.`}
          </span>
          <span className="font-medium text-primary">Review</span>
        </a>
      )}
      {!phone && setup && (!nudgeDismissed || staleClientRecently(setup)) && (
        <SetupNudge
          setup={setup}
          sessions={status?.conversations ?? 0}
          onOpen={() => go("settings", "start")}
          onDismiss={() => {
            setNudgeDismissed(true);
            try {
              localStorage.setItem("ct-setup-nudge", "dismissed");
            } catch {
              /* ignore */
            }
          }}
        />
      )}
    </>
  );

  return (
    <TooltipProvider delayDuration={300}>
      <div className="ct-workspace flex h-full">
        {/* Sidebar: fixed on desktop, a drawer on narrow screens. */}
        <aside id="workspace-navigation" className="ct-nav-region hidden shrink-0 md:block" data-compact={compactRail}
          onPointerEnter={e => { if (e.pointerType === "mouse") setRailHovered(true); }}
          onPointerLeave={() => setRailHovered(false)}>{sidebar(compactRail)}</aside>
        {navOpen && (
          <dialog ref={menuDialog} aria-label="Navigation menu" onCancel={() => setNavOpen(false)}
            className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 backdrop:bg-black/40" onClick={() => setNavOpen(false)}>
            <aside id="mobile-navigation" className="absolute inset-y-0 left-0 w-64 overflow-y-auto border-r bg-sidebar" onClick={(e) => e.stopPropagation()}>
              {sidebar(false, true)}
            </aside>
          </dialog>
        )}

        <main className="ct-workspace-main relative min-w-0 flex-1 overflow-y-auto pb-20 md:pb-0">
          {page !== "rooms" && <><header className="ct-toolbar">
            <button type="button" className="ct-menu-toggle" aria-controls="workspace-navigation" aria-expanded={!compactRail}
              title={collapsed ? "Keep navigation expanded" : "Collapse navigation"} onClick={toggleRail}>
              {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
              {collapsed ? "Expand menu" : "Collapse menu"}
            </button>
            <a href="#/search" className="ct-search-jump" aria-label="Search Crossthreads" onClick={() => {
              if (page === "search") document.querySelector<HTMLInputElement>('main input:not([type="date"])')?.focus();
            }}><SearchIcon size={16} /> Search Crossthreads <kbd>/</kbd></a>
            <span className="ct-place">{place}</span>
            {localDevice && <span className="ct-device"><Laptop size={14} />{localDevice}</span>}
          </header>
          <div className="sticky top-0 z-30 flex items-center gap-2 border-b bg-background/80 px-4 py-2 backdrop-blur md:hidden">
            <Button variant="ghost" size="icon-sm" onClick={() => setNavOpen(true)} aria-label="Open navigation menu" aria-expanded={navOpen} aria-controls="mobile-navigation">
              <Menu />
            </Button>
            <img src="/mark.png" alt="" className="h-5 w-5" />
            <span className="font-semibold">Crossthreads</span>
          </div>
          </>}
          <div data-project={page==="rooms" || undefined} className="ct-page mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-7">
            {page === "threads" && (
              <HomePage
                devices={devices}
                localDevice={localDevice}
                readOnly={phone}
                refreshKey={boardKey}
                onOpenThread={setOpenThread}
                onNewThread={() => setNewThread(true)}
                onToast={onToast}
                onError={onError}
                header={nudges}
                rooms={rooms}
                canPost={!!session?.can_post}
              />
            )}
            {page === "search" && (
              <SearchPage
                phone={phone}
                mode={sub === "ask" ? "ask" : "find"}
                onMode={(m) => go("search", m)}
                onOpenSession={(id, device) => setTranscript({ id, device })}
                onShowThreadOf={(id) => setOpenThread({ id })}
                onError={onError}
              />
            )}
            {page === "insights" && (
              <InsightsPage
                tab={(["overview", "weekly", "themes", "analyses"].includes(sub) ? sub : "overview") as InsightsTab}
                onTab={(t) => go("insights", t)}
                onOpenSession={(id, device) => setTranscript({ id, device })}
              />
            )}
            {page === "devices" && <DevicesPage onError={onError} onToast={onToast} />}
            {page === "settings" && (
              <SettingsPage
                tab={(["start", "models", "voices", "index", "help"].includes(sub) ? sub : "start") as SettingsTab}
                onTab={(t) => go("settings", t)}
                go={go}
                onError={onError}
              />
            )}
            <div className={page === "rooms" ? "" : "hidden"}>
              <RoomsPage navigation={<>
                <button type="button" className="project-shell-toggle hidden md:inline-flex" aria-label={collapsed ? "Expand navigation" : "Collapse navigation"} aria-expanded={!compactRail} aria-controls="workspace-navigation" onClick={toggleRail}>{collapsed ? <PanelLeftOpen size={17}/> : <PanelLeftClose size={17}/>}</button>
                <button type="button" className="project-shell-toggle inline-flex md:hidden" aria-label="Open navigation menu" aria-controls="mobile-navigation" aria-expanded={navOpen} onClick={()=>setNavOpen(true)}><Menu size={17}/></button>
              </>} onOpenThread={setOpenThread} onOpenSession={id => setTranscript({id})} canManageCrew={!!session && !phone} onRooms={setRooms} active={page === "rooms"} onError={onError} canPost={!!session?.can_post} onListening={setRoomsListening} onAsks={setAgentAsks} />
            </div>
          </div>
        </main>

        {/* Phone: a bottom tab bar. */}
        <nav className="fixed inset-x-0 bottom-0 z-30 flex border-t bg-background/95 backdrop-blur md:hidden" aria-label="Main">
          {nav.map(([p, icon, label]) => (
            <a key={p} href={`#/${p}`} aria-current={active(p) ? "page" : undefined} className={cn("flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] [&>svg]:h-5 [&>svg]:w-5", active(p) ? "text-primary" : "text-muted-foreground")}>
              {icon}
              {label}
            </a>
          ))}
        </nav>
      </div>

      <ThreadSheet
        target={openThread}
        projects={rooms ?? []}
        threads={threads}
        devices={devices}
        localDevice={localDevice}
        readOnly={phone}
        onClose={() => setOpenThread(null)}
        onChanged={() => setBoardKey((k) => k + 1)}
        onOpenSession={(id, device) => setTranscript({ id, device })}
        onToast={onToast}
        onError={onError}
      />
      <TranscriptSheet
        id={transcript?.id ?? null}
        device={transcript?.device}
        onClose={() => setTranscript(null)}
        onShowThread={(id) => {
          setTranscript(null);
          setOpenThread({ id });
          go("threads");
        }}
        onError={onError}
      />
      <NewThreadDialog
        open={newThread}
        onOpenChange={setNewThread}
        onCreated={(_, m) => {
          onToast(m);
          setBoardKey((k) => k + 1);
        }}
        onError={onError}
      />

      {/* Notifications */}
      <div className="pointer-events-none fixed bottom-20 right-4 z-[60] flex w-[min(24rem,calc(100%-2rem))] flex-col gap-2 md:bottom-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.error ? "alert" : "status"}
            className={cn(
              "pointer-events-auto flex items-start gap-2 rounded-lg border bg-popover p-3 text-sm shadow-lg animate-in slide-in-from-bottom-2",
              t.error && "border-destructive/50",
            )}
          >
            <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", t.error ? "bg-destructive" : "bg-success")} />
            <span className="flex-1">{t.text}</span>
            <button className="text-muted-foreground hover:text-foreground" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} aria-label="Dismiss">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </TooltipProvider>
  );
}

function Dot({ live = false }: { live?: boolean }) {
  return <span className={cn("h-2 w-2 rounded-full", live ? "animate-pulse-dot bg-success" : "bg-primary")} />;
}

function Count({ n }: { n: number }) {
  return <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 text-primary-foreground">{n}</span>;
}
