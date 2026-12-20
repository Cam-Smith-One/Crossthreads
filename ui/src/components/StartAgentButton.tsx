// Starts an away agent again in a fresh terminal session. It catches up on the
// room and answers what it missed.
import * as React from "react";
import { Play } from "lucide-react";
import { startAgent } from "@/lib/startAgent";
import { cn } from "@/lib/utils";

export function StartAgentButton({ room, agent, name, className, onError, onStarted }: {
  room: string;
  agent: string;
  name: string;
  className?: string;
  onError?: (message: string) => void;
  onStarted?: (message: string) => void;
}) {
  const [state, setState] = React.useState<"" | "starting" | "opened">("");
  React.useEffect(() => {
    if (state !== "opened") return;
    const t = window.setTimeout(() => setState(""), 90_000);
    return () => window.clearTimeout(t);
  }, [state]);
  return <button type="button" className={cn("ct-start-agent", className)} disabled={!!state}
    title={state === "opened" ? name + "’s terminal is opening. It will catch up and reply here." : "Open a new terminal for " + name + " so it catches up and replies"}
    onClick={async e => {
      e.stopPropagation();
      setState("starting");
      try { const message = await startAgent(room, agent); onStarted?.(message); setState("opened"); }
      catch (err) { setState(""); onError?.(String(err).replace(/^Error:\s*/, "")); }
    }}>
    <Play aria-hidden />{state === "starting" ? "Starting…" : state === "opened" ? "Opening…" : "Start " + name}
  </button>;
}
