type Run = { id: string; task?: string | null; status: string };

/** Match a receipt from this composer even when other runs start in the same room. */
export function followFactoryTask(
  id: string, signal: AbortSignal, read: () => Promise<{runs: Run[]}>,
  open: (task: string) => Promise<boolean>, stopped: () => void, delay = 1500,
) {
  let timer: ReturnType<typeof setTimeout>;
  function cancel() { clearTimeout(timer); }
  signal.addEventListener("abort", cancel, {once:true});
  async function check() {
    if (signal.aborted) return;
    try {
      const {runs} = await read();
      if (signal.aborted) return;
      const run = runs.find(r => r.id === id);
      if (run?.task && await open(run.task)) return;
      if (run && !run.task && run.status !== "running") { stopped(); return; }
    } catch { /* A reconnect can recover the original receipt. */ }
    if (!signal.aborted) timer = setTimeout(check, delay);
  }
  void check();
}
