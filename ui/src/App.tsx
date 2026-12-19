import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  FolderGit2,
  Search as SearchIcon,
  Settings as SettingsIcon,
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
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThreadSheet } from "@/components/ThreadSheet";
import { NewThreadDialog } from "@/components/NewThreadDialog";
import { TranscriptSheet } from "@/components/TranscriptSheet";
import { AppSidebar } from "@/components/AppSidebar";
import { TopBar } from "@/components/TopBar";
import { sidebarRoute } from "@/lib/sidebar";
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
const PLACE: Record<Page, string> = { threads: "Activity", rooms: "Projects", search: "Search", insights: "Insights", devices: "Devices", settings: "Settings" };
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
  const compactRail = collapsed;
  const [hash, setHash] = useState(() => window.location.hash);
  const [currentRoom, setCurrentRoom] = useState<string | undefined>();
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
    setHash(window.location.hash);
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
    setCollapsed(!collapsed);
    try { localStorage.setItem("ct-nav-expanded", String(collapsed)); } catch { /* Storage is optional. */ }
  }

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
          ["settings", <SettingsIcon key="g" />, "Settings", setupLeft > 0 ? <Count n={setupLeft} /> : null],
        ] as [Page, React.ReactNode, string, React.ReactNode?][])),
  ];
  const active = (p: Page) => page === p || (p === "search" && page === "insights" && sub !== "weekly");
  const sideRoute = { ...sidebarRoute(hash), page };
  const roomInView = page === "rooms" ? sideRoute.room ?? currentRoom : undefined;
  const taskInView = roomInView && sideRoute.task ? rooms?.find(r => r.room === roomInView)?.tasks?.find(t => t.id === sideRoute.task) : undefined;
  const place = page === "rooms" ? taskInView?.title ?? "Project chat" : PLACE[page];
  const sidebar = (compact: boolean, drawer = false) => <AppSidebar rooms={rooms} route={{ ...sideRoute, room: roomInView }} phone={phone}
    compact={compact} drawer={drawer} theme={theme} setupLeft={setupLeft} weeklyUnseen={weeklyUnseen}
    onToggleTheme={toggleTheme} onToggleCompact={toggleRail} onClose={() => setNavOpen(false)} />;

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
        <aside id="workspace-navigation" className="ct-nav-region hidden shrink-0 md:block" data-compact={compactRail}>{sidebar(compactRail)}</aside>
        {navOpen && (
          <dialog ref={menuDialog} aria-label="Navigation menu" onCancel={() => setNavOpen(false)}
            className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-transparent p-0 backdrop:bg-black/40" onClick={() => setNavOpen(false)}>
            <aside id="mobile-navigation" className="absolute inset-y-0 left-0 w-64 overflow-y-auto border-r bg-sidebar" onClick={(e) => e.stopPropagation()}>
              {sidebar(false, true)}
            </aside>
          </dialog>
        )}

        <main className="ct-workspace-main relative flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
          <TopBar rooms={rooms} room={roomInView} place={place} device={localDevice} onMenu={() => setNavOpen(true)} menuOpen={navOpen} />
          <div className="ct-main-scroll min-h-0 flex-1 overflow-y-auto" data-project={page === "rooms" || undefined}>
          <div data-project={page==="rooms" || undefined} className={page === "rooms" ? "ct-page h-full" : "ct-page mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-7"}>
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
            <div className={page === "rooms" ? "h-full" : "hidden"}>
              <RoomsPage onSelected={setCurrentRoom} onOpenThread={setOpenThread} onOpenSession={id => setTranscript({id})} canManageCrew={!!session && !phone} onRooms={setRooms} active={page === "rooms"} onError={onError} canPost={!!session?.can_post} onListening={setRoomsListening} onAsks={setAgentAsks} />
            </div>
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
      <div className="pointer-events-none fixed right-4 top-14 z-[60] flex w-[min(24rem,calc(100%-2rem))] flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.error ? "alert" : "status"}
            className={cn(
              "pointer-events-auto flex items-start gap-2 rounded-lg border bg-popover p-3 text-sm shadow-lg animate-in slide-in-from-top-2",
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
