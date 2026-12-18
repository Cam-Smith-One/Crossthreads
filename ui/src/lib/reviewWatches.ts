import { useEffect, useState } from "react";
import { getTaskGitEvidence } from "@/api";
import type { pendingCalls } from "./incomingCalls";

type ReviewWatch = { room: string; task: string; project: string; reviewer: string; title: string };
type Call = ReturnType<typeof pendingCalls>[number];
const key = "ct-review-watches";
const event = "ct-review-watches-changed";
function watches(): ReviewWatch[] {
  try {
    const values = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(values) ? values.filter(w => w && [w.room,w.task,w.project,w.reviewer,w.title].every(x => typeof x === "string")) : [];
  } catch { return []; }
}

export function isReviewWatched(room: string, task: string) {
  return watches().some(w => w.room === room && w.task === task);
}
export function watchReview(watch: ReviewWatch, enabled: boolean) {
  const next = watches().filter(w => w.room !== watch.room || w.task !== watch.task);
  if (enabled) next.push(watch);
  localStorage.setItem(key, JSON.stringify(next));
  window.dispatchEvent(new Event(event));
}

export function useReviewCalls(enabled: boolean): Call[] {
  const [calls,setCalls] = useState<Call[]>([]);
  useEffect(() => {
    if (!enabled) { setCalls([]); return; }
    let live = true, running = false, again = false;
    async function check() {
      if (document.hidden) return;
      if (running) { again = true; return; }
      running = true;
      const result: Call[] = [];
      try {
        for (const w of watches()) {
          if (!live) return;
          try {
            const {pr} = await getTaskGitEvidence(w.project,w.task);
            if (!pr || pr.stale || pr.state.toUpperCase() !== "OPEN") continue;
            const failed = pr.checks.filter(c => c.state === "failed").map(c => c.name).sort();
            const requested = pr.review_decision === "CHANGES_REQUESTED";
            if (!failed.length && !requested) continue;
            const reason = [requested && "Changes requested", failed.length && "Failed checks: " + failed.join(", ")].filter(Boolean).join(" · ");
            result.push({ key:JSON.stringify([w.room,w.task,pr.head_sha,reason]), room:w.room, task:w.task,
              label:"Pull request #" + pr.number, caller:w.reviewer, title:w.title, reason, approval:false, updated:Date.now() });
          } catch { /* An unreachable provider cannot confirm a current failure. */ }
        }
        if (live) setCalls(result);
      } finally {
        running = false;
        if (live && again) { again = false; void check(); }
      }
    }
    const changed = () => void check();
    const stored = (e: StorageEvent) => { if (e.key === key) changed(); };
    const timer = window.setInterval(changed, 60000);
    void check();
    window.addEventListener(event, changed);
    window.addEventListener("storage", stored);
    document.addEventListener("visibilitychange", changed);
    return () => { live = false; clearInterval(timer); window.removeEventListener(event,changed);
      window.removeEventListener("storage",stored); document.removeEventListener("visibilitychange",changed); };
  }, [enabled]);
  return calls;
}
