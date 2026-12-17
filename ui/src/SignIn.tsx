// The local daemon issues single-use tickets to the CLI. Redeem them in the
// tab that needs the session cookie, even when the CLI uses another browser.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2, LockKeyhole } from "lucide-react";
import { redeemSignInTicket } from "./api";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Brand, CommandLine, Notice } from "@/components/common";

const RETURN_ROUTE = "ct-sign-in-return";
function safeRoute(hash: string) {
  return hash.length <= 4096 && /^#\/(threads|rooms|search|insights|devices|settings)(?:\/[^\s]*)?$/.test(hash) ? hash : "";
}

function destination() {
  if (window.location.pathname !== "/login") return safeRoute(window.location.hash);
  try { return safeRoute(sessionStorage.getItem(RETURN_ROUTE) || ""); }
  catch { return ""; }
}

function ticketFromLink(link: string) {
  let url: URL;
  try { url = new URL(link.trim()); }
  catch { throw new Error("Paste the complete sign-in link, including the part after #."); }
  if (url.origin !== location.origin || url.username || url.password) {
    throw new Error(`Use a sign-in link for ${location.origin}. The link you pasted belongs to a different address.`);
  }
  const [token, context] = url.hash.slice(1).split("?", 2);
  if (url.pathname !== "/login" || url.search || !/^[a-f0-9]{48}$/.test(token)) {
    throw new Error("Paste the complete /login link issued by Crossthreads.");
  }
  const params = new URLSearchParams(context);
  const room = params.get("room");
  const route = new URLSearchParams();
  for (const key of ["task", "voice"]) {
    const value = params.get(key);
    if (value) route.set(key,value);
  }
  if (params.get("compose")==="factory-mic") route.set("compose","factory-mic");
  return {token, project:room ? "#/rooms/" + encodeURIComponent(room) + (route.size ? "?" + route : "") : ""};
}

export function SignIn() {
  const [initialLink] = useState(() => location.pathname === "/login" && location.hash ? location.href : "");
  const [returnTo] = useState(destination);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(Boolean(initialLink));
  const [error, setError] = useState("");
  const started = useRef(false);
  const pending = useRef(false);
  const projectDesk = location.port === "48736";

  const signIn = useCallback(async (raw: string) => {
    if (pending.current) return;
    pending.current = true;
    setError("");
    setBusy(true);
    setLink("");
    try {
      const {token,project} = ticketFromLink(raw);
      await redeemSignInTicket(token);
      try { sessionStorage.removeItem(RETURN_ROUTE); } catch { /* Private browsing. */ }
      // Restore only the app's hash route. Reload also refreshes App's signedOut state.
      history.replaceState(null, "", "/" + (project || returnTo));
      location.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed. Get a fresh link and try again.");
      setBusy(false);
    } finally { pending.current = false; }
  }, [returnTo]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (initialLink) {
      history.replaceState(null, "", "/login");
      void signIn(initialLink);
    } else if (location.pathname !== "/login") {
      try {
        if (returnTo) sessionStorage.setItem(RETURN_ROUTE, returnTo);
        else sessionStorage.removeItem(RETURN_ROUTE);
      } catch { /* A pasted link still restores the in-memory route. */ }
    }
  }, [initialLink, returnTo, signIn]);

  return (
    <div className="flex min-h-full flex-col items-center bg-muted/30 px-4 py-10 sm:justify-center">
      <Brand className="mb-8" />
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <LockKeyhole className="size-5 text-primary" /> Sign in to this tab
          </CardTitle>
          <CardDescription className="leading-relaxed">{projectDesk
            ? "Double-click Copy Project Desk sign-in.command in the project’s scripts folder, then paste the link below."
            : "Run this command on the computer hosting Crossthreads, then paste its sign-in link below."}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {projectDesk && <p className="text-xs text-muted-foreground">Or run this from the Crossthreads repository.</p>}
          <CommandLine cmd={projectDesk ? '"./scripts/Copy Project Desk sign-in.command"' : "crossthreads open --print"} />
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); void signIn(link); }}>
            <label className="desk-field">One-time sign-in link
              <Input type="password" value={link} onChange={e => setLink(e.target.value)}
                autoComplete="off" spellCheck={false} disabled={busy}
                placeholder={location.origin + "/login#…"} />
            </label>
            <p className="text-xs leading-relaxed text-muted-foreground">The link works once and expires after 60 seconds.</p>
            {error && <Notice tone="error" title="Couldn’t sign in">{error}</Notice>}
            <Button className="w-full" type="submit" disabled={busy || !link.trim()}>
              {busy ? <><Loader2 className="size-4 animate-spin" />Signing in…</> : <>Sign in to this tab<ArrowRight /></>}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
