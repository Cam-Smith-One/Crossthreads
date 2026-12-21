import { useEffect, useState } from "react";
import { Activity, ArrowRight } from "lucide-react";
import { getMetrics, type WorkMetrics, type WorkflowSignal } from "@/api";
import { Notice, Segmented, SourceList } from "@/components/common";
import { Card } from "@/components/ui/card";
import { Empty } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";

const stages: Record<string, { label: string; description: string }> = {
  context: { label: "Bring context", description: "Point to a handover, spec or existing project context." },
  explore: { label: "Explore options", description: "Compare approaches or ask for a recommendation before building." },
  prototype: { label: "Prototype", description: "Ask for a prototype, mockup or demo." },
  delegate: { label: "Delegate", description: "Assign work to another agent or ask for subagents." },
  review: { label: "Review and test", description: "Ask for review, verification or tests." },
  release: { label: "Prepare to ship", description: "Ask about pull requests, merges, pushes or deployment." },
  reuse: { label: "Carry lessons forward", description: "Capture a decision or ask for a reusable skill, rule or runbook." },
};
const loops: Record<string, string> = {
  prototype_then_review: "Prototype → review",
  review_then_release: "Review → ship",
};
type Window = "30" | "90";

function windowFilters(days: number) {
  const today = new Date();
  const date = (offset: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset)).toISOString().slice(0, 10);
  return [{ since: date(1 - days), until: date(0) }, { since: date(1 - days * 2), until: date(-days) }];
}

function Examples({ row, onOpen }: { row: WorkflowSignal; onOpen: (id: string) => void }) {
  if (!row.examples.length) return null;
  return <details className="text-xs">
    <summary className="cursor-pointer text-muted-foreground hover:text-foreground">See matching sessions</summary>
    <SourceList ids={row.examples} onOpen={onOpen} className="mt-2"/>
  </details>;
}

export function WorkPatterns({ onOpenSession }: { onOpenSession: (id: string) => void }) {
  const [period, setPeriod] = useState<Window>("30");
  const [result, setResult] = useState<{ period: Window; current?: WorkMetrics | null; previous?: WorkMetrics | null; error?: boolean }>();

  useEffect(() => {
    let active = true;
    const [current, previous] = windowFilters(Number(period));
    Promise.allSettled([getMetrics(current), getMetrics(previous)]).then(([now, prior]) => {
      if (!active) return;
      if (now.status === "rejected") setResult({ period, error: true });
      else setResult({ period, current: now.value, previous: prior.status === "fulfilled" ? prior.value : undefined });
    });
    return () => { active = false; };
  }, [period]);

  const selected = result?.period === period ? result : undefined;
  const observed = selected?.current?.workflow;
  const baseline = selected?.previous?.workflow;
  const sample = observed?.prompted_sessions ?? 0;
  const rows = observed?.signals.filter(row => Object.prototype.hasOwnProperty.call(stages, row.kind)) ?? [];
  const repeated = observed?.signals.filter(row => Object.prototype.hasOwnProperty.call(loops, row.kind) && row.sessions > 0) ?? [];
  const rate = (count: number, total: number) => Math.round(100 * count / total);
  const compare = sample >= 10 && (baseline?.prompted_sessions ?? 0) >= 10;

  return <section className="space-y-4" aria-labelledby="work-patterns-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="work-patterns-title" className="text-xl font-semibold tracking-tight">Your workflow</h2>
        <p className="mt-1 text-sm text-muted-foreground">Patterns in the instructions you give your agents.</p>
      </div>
      <Segmented<Window> label="Workflow period" value={period} onChange={setPeriod} options={[
        { value: "30", label: "30 days" }, { value: "90", label: "90 days" },
      ]}/>
    </div>
    {!selected ? <Skeleton className="h-64"/> : selected.error ? <Notice tone="error" title="Couldn't load workflow patterns">Try reopening Analyses.</Notice>
      : !observed && selected.current?.sessions ? <Notice title="Workflow patterns need the updated Crossthreads service">Restart the local app to load the new metrics.</Notice>
      : !sample ? <Empty icon={<Activity/>} title="No indexed prompts in this period">Choose a longer period or index your agent sessions.</Empty>
      : <>
        <Card className="space-y-4 p-4 shadow-none sm:p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-semibold">What you ask agents to do</h3>
            <p className="text-xs tabular-nums text-muted-foreground">{sample} session{sample === 1 ? "" : "s"} with prompts</p>
          </div>
          {rows.map(row => {
            const stage = stages[row.kind];
            const percent = rate(row.sessions, sample);
            const before = baseline?.signals.find(signal => signal.kind === row.kind);
            const change = compare && baseline && before ? percent - rate(before.sessions, baseline.prompted_sessions) : null;
            return <div key={row.kind} className="grid items-start gap-x-4 gap-y-1 sm:grid-cols-[minmax(10rem,1fr)_minmax(0,2fr)]">
              <h4 className="text-sm font-medium" title={stage.description}>{stage.label}</h4>
              <div className="space-y-1.5">
                <div className="flex items-center gap-3">
                  <meter className="work-pattern-meter min-w-0 flex-1" aria-label={stage.label} min={0} max={100} value={percent}>{percent}%</meter>
                  <span className="w-24 shrink-0 text-right text-xs tabular-nums">{row.sessions} of {sample} · {percent}%</span>
                </div>
                {change !== null && change !== 0 && <p className="text-xs text-muted-foreground">{change > 0 ? "+" : "−"}{Math.abs(change)} percentage points vs. prior period</p>}
                <Examples row={row} onOpen={onOpenSession}/>
              </div>
            </div>;
          })}
          <p className="border-t pt-3 text-xs leading-relaxed text-muted-foreground">Computed locally from recognizable phrases in your prompts. Sessions can count in several rows. Requests alone do not establish what was completed.</p>
        </Card>
        {repeated.length > 0 && <div className="grid gap-3 sm:grid-cols-2">
          {repeated.map(row => <Card key={row.kind} className="space-y-2 p-4 shadow-none">
            <h3 className="flex items-center gap-2 text-sm font-semibold"><ArrowRight aria-hidden size={15}/>{loops[row.kind]}</h3>
            <p className="text-sm text-muted-foreground">These requests appeared in that order in separate turns across {row.sessions} session{row.sessions === 1 ? "" : "s"}.</p>
            <Examples row={row} onOpen={onOpenSession}/>
          </Card>)}
        </div>}
      </>}
  </section>;
}
