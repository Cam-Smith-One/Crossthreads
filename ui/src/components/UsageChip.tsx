// Provider usage in the sidebar footer: a compact chip that opens a panel with
// one row per tool. A live limit shows as a bar with time to reset; a tool
// with no reported limit says so instead of showing zero.
import * as React from "react";
import { Gauge } from "lucide-react";
import { getGlance, type Glance, type ProviderUsage } from "@/api";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AgentMark } from "./AgentMark";
import { type AgentTech } from "@/lib/agentTech";
import { usagePercent, usageTone, resetLabel, toolShortName } from "@/lib/usage";

const REFRESH_MS = 5 * 60_000;

let cached: { glance: Glance | null; failed: boolean; at: number; loading?: Promise<void> } = { glance: null, failed: false, at: 0 };
const listeners = new Set<() => void>();
function refreshGlance() {
  if (cached.loading) return;
  cached.loading = getGlance().then(g => { cached = { glance: g, failed: false, at: Date.now() }; })
    .catch(() => { cached = { ...cached, failed: true, at: Date.now(), loading: undefined }; })
    .finally(() => { cached.loading = undefined; listeners.forEach(l => l()); });
}

/** The daemon's usage glance, shared by every caller and refreshed every five minutes. */
export function useGlance() {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    listeners.add(bump);
    if (Date.now() - cached.at > REFRESH_MS) refreshGlance();
    const timer = window.setInterval(refreshGlance, REFRESH_MS);
    return () => { listeners.delete(bump); window.clearInterval(timer); };
  }, []);
  return { glance: cached.glance, failed: cached.failed };
}

export function UsageChip({ compact = false }: { compact?: boolean }) {
  const { glance, failed } = useGlance();
  const providers = (glance?.providers ?? []).filter(p => p.week_sessions > 0 || p.quota);
  const tightest = providers.filter(p => p.quota).sort((a, b) => usagePercent(b.quota!) - usagePercent(a.quota!))[0];
  const pct = tightest?.quota ? usagePercent(tightest.quota) : null;
  const summary = pct === null ? "Usage" : `${toolName(tightest.tool)} ${pct}%`;
  return <Popover>
    <PopoverTrigger asChild>
      <button type="button" className="ct-usage-chip" data-tone={pct === null ? undefined : usageTone(pct)} aria-label={"Provider usage: " + summary} title="Provider usage">
        <Gauge aria-hidden />{!compact && <span>{summary}</span>}
      </button>
    </PopoverTrigger>
    <PopoverContent side="top" align="start" className="ct-usage-panel">
      <header><strong>Usage</strong><small>{glance ? "Updated " + new Date(glance.generated_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : failed ? "Unavailable" : "Loading…"}</small></header>
      {failed && !glance && <p className="ct-usage-empty">Usage could not be loaded from this computer’s daemon.</p>}
      {glance && !providers.length && <p className="ct-usage-empty">No sessions this week yet.</p>}
      <ul>{providers.map(p => <UsageRow key={p.tool} usage={p} />)}</ul>
      <p className="ct-usage-note">Limits appear when a tool reports them. Session counts come from your indexed history.</p>
    </PopoverContent>
  </Popover>;
}

function UsageRow({ usage }: { usage: ProviderUsage }) {
  const q = usage.quota;
  const pct = q ? usagePercent(q) : null;
  return <li className="ct-usage-row">
    <div className="ct-usage-head"><AgentMark tech={usage.tool as AgentTech} /><strong>{toolName(usage.tool)}</strong>
      <span>{pct === null ? "No limit reported" : pct + "% used"}</span></div>
    {q && <div className="ct-usage-bar" data-tone={usageTone(pct!)} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct!} aria-label={toolName(usage.tool) + " usage"}>
      <i style={{ width: Math.min(100, pct!) + "%" }} /></div>}
    <small>{usage.today_sessions} today · {usage.week_sessions} this week{q ? " · " + resetLabel(q.resets_at) : ""}</small>
  </li>;
}

const toolName = toolShortName;
