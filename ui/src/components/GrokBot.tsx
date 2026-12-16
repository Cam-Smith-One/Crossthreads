import { useEffect, useRef, useState } from "react";
import { Bot } from "lucide-react";
import { assignGrokBot, grokBotRoom, configureGrokBot, getGrokBot, pollGrokBot, type GrokBotConnection, type GrokBotJob, type RoomTask } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

const changed = "ct-grok-bot-configured";
export function useGrokBot(enabled: boolean) {
  const [bot, setBot] = useState<GrokBotConnection>();
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const update = () => getGrokBot().then(value => { if (active) setBot(value); }).catch(() => {});
    void update();
    window.addEventListener(changed, update);
    return () => { active = false; window.removeEventListener(changed, update); };
  }, [enabled]);
  return enabled ? bot : undefined;
}

export function GrokBot({room, tasks = [], selectedTask, onChanged}: {
  room?: string; tasks?: RoomTask[]; selectedTask?: string; onChanged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [connection, setConnection] = useState<GrokBotConnection>();
  const [configure, setConfigure] = useState(false);
  const [url, setUrl] = useState("");
  const [alias, setAlias] = useState("");
  const [secret, setSecret] = useState("");
  const [id, setId] = useState("");
  const [autoRoute, setAutoRoute] = useState<boolean>();
  const [job, setJob] = useState<GrokBotJob>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const retryRequest = useRef({task:"", id:""});
  const task = tasks.find(t => t.id === id);
  function close(value: boolean) { setOpen(value); if (!value) setSecret(""); }
  useEffect(() => {
    if (!open) return;
    let active = true;
    setError(""); setConfigure(false); setBusy(true);
    getGrokBot().then(c => {
      if (!active) return;
      setConnection(c); setUrl(c.url || ""); setAlias(c.bot || ""); setConfigure(!c.ready);
    }).catch(e => { if (active) setError(String(e)); }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [open]);
  useEffect(() => { if (open) setId(selectedTask || ""); }, [open, selectedTask]);
  useEffect(() => {
    if (!open || !room || !id || !connection?.ready || configure) { setJob(undefined); return; }
    let active = true;
    let running = false;
    let terminal = false;
    const check = async () => {
      if (running || terminal) return;
      running = true;
      try {
        const result = await pollGrokBot(room, id);
        if (active) { setJob(result); setError(""); terminal = result.status === "done"; }
      } catch (e) { if (active) setError(String(e)); }
      finally { running = false; }
    };
    setJob(undefined); void check();
    const timer = window.setInterval(check, 4500);
    return () => { active = false; window.clearInterval(timer); };
  }, [open, id, room, configure, connection?.ready]);
  useEffect(() => {
    setAutoRoute(undefined);
    if (!room || !open || !connection?.ready || configure) return;
    let active = true;
    grokBotRoom(room).then(r => { if (active) setAutoRoute(r.enabled); })
      .catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [room, open, configure, connection?.ready, connection?.url, connection?.bot]);
  async function setDelegation(enabled: boolean) {
    if (!room) return;
    setBusy(true); setError("");
    try { setAutoRoute((await grokBotRoom(room, enabled)).enabled); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError("");
    try {
      const c = await configureGrokBot(url.trim(), alias.trim(), secret.trim() || undefined);
      setConnection(c); setSecret(""); setConfigure(!c.ready); window.dispatchEvent(new Event(changed));
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  async function dispatch() {
    if (!room || !id) return;
    setBusy(true); setError("");
    try {
      if (retryRequest.current.task !== id) retryRequest.current = {task:id, id:crypto.randomUUID()};
      setJob(await assignGrokBot(room, id, job?.status === "failed" ? {retry:true,request_id:retryRequest.current.id} : undefined));
      retryRequest.current = {task:"", id:""};
      onChanged?.();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={close}><DialogTrigger asChild><Button variant="outline" type="button" size={room ? "sm" : "default"}><Bot/>Grok Bot</Button></DialogTrigger>
    <DialogContent className="max-h-[85vh] overflow-y-auto"><DialogHeader><DialogTitle>Grok Bot</DialogTitle>
      <DialogDescription>Send work to a webhook-triggered Grok routine and receive its answer in your project conversation.</DialogDescription></DialogHeader>
      {configure ? <div className="grid gap-3">
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground"><li>Ask your Grok Bot to create a webhook-triggered routine. Have it POST its answer to the callback URL supplied in each task.</li>
        <li>Configure that routine’s webhook URL and key on your Crossthreads relay. Keep the routine active and allow task requests through its filter.</li>
        <li>Enter the relay origin, bot alias and desktop bearer supplied by your relay operator.</li></ol>
        <details className="rounded-md border bg-muted/25 p-3 text-sm">
          <summary className="cursor-pointer font-medium">Set up a relay from the Crossthreads checkout</summary>
          <div className="mt-2 space-y-2 text-xs text-muted-foreground">
            <p>From the repository root, run the local self-test and enter the routine credentials when setup prompts you.</p>
            <pre className="overflow-x-auto rounded bg-muted p-2">{"python3 scripts/grok-bot.py self-test\npython3 scripts/grok-bot.py setup"}</pre>
            <p>Start the relay behind your HTTPS proxy. Both your bot and desktop need access to its public origin.</p>
            <pre className="overflow-x-auto rounded bg-muted p-2">python3 scripts/grok-bot.py start</pre>
            <p>In a second terminal, run the connection helper for the relay URL, alias and desktop bearer instructions.</p>
            <pre className="overflow-x-auto rounded bg-muted p-2">python3 scripts/grok-bot.py connect</pre>
            <p>The full deployment guide is in <code>services/grokbot-relay/README.md</code>.</p>
          </div>
        </details>
        <label className="desk-field">Relay URL<Input type="url" placeholder="https://relay.example.com" value={url} onChange={e=>setUrl(e.target.value)}/></label>
        <label className="desk-field">Bot alias<Input placeholder="reviewer" value={alias} maxLength={64} onChange={e=>setAlias(e.target.value)}/></label>
        <label className="desk-field">Desktop bearer<Input type="password" autoComplete="off" spellCheck={false} value={secret} placeholder={connection?.has_token ? "Saved on this computer" : "Relay access token"} onChange={e=>setSecret(e.target.value)}/></label>
        <Button type="button" disabled={busy || !url.trim() || !alias.trim() || ((!connection?.has_token || url.trim().replace(/\/$/, "") !== connection.url) && !secret.trim())} onClick={save}>Save connection</Button>
      </div> : connection?.ready && <>
        <p className="break-all text-sm"><strong>{connection.bot}</strong> · {connection.url}</p>
        <Button type="button" size="sm" variant="outline" className="justify-self-start" onClick={()=>setConfigure(true)}>Edit connection</Button>
        {room ? <div className="grid gap-3 border-t pt-3">
          <div className="grid gap-1 rounded-md border p-3">
            <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={autoRoute === true}
              disabled={busy || autoRoute === undefined} onChange={e => setDelegation(e.target.checked)}/>Let agents delegate to {connection.bot} in this project</label>
            <p className="break-words text-xs text-muted-foreground">New tasks assigned to <code>{connection.author}</code> will send their title and brief to {connection.url}. The bot’s response returns to the task and project conversation.</p>
          </div>
          <label className="desk-field">Project task<NativeSelect value={id} disabled={busy} onChange={e=>setId(e.target.value)}><option value="">Choose a task</option>
            {tasks.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</NativeSelect></label>
          {task && <><p className="text-sm">Sending assigns this task to {connection.bot} and shares its title and brief with the relay.</p>
            <details className="text-sm"><summary>Preview task</summary><p className="mt-2 whitespace-pre-wrap break-words">{task.title}{"\n"}{task.brief}</p></details>
            {job && job.status !== "unassigned" && <p role="status" className="whitespace-pre-wrap break-words text-sm"><strong>{job.status === "pending" ? "Awaiting callback" : job.status === "done" ? "Completed" : job.status === "unconfirmed" ? "Receipt unconfirmed" : "Delivery failed"}</strong> · {job.message}</p>}
            {job?.status === "done" && task.result && <p className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{task.result}</p>}
            {job && (job.status === "unassigned" || job.status === "failed" || job.status === "unconfirmed") && <Button type="button" disabled={busy || ["cancelled","done"].includes(task.status)} onClick={dispatch}>{job.status === "failed" ? "Retry task" : job.status === "unconfirmed" ? "Retry same delivery" : "Send task to bot"}</Button>}
          </>}
          <p className="text-xs text-muted-foreground">For a new question, choose {connection.bot} in the project’s message or voice picker.</p>
        </div> : <Button asChild variant="secondary" onClick={()=>close(false)}><a href="#/rooms">Open Projects</a></Button>}
      </>}
      {busy && <p role="status" className="text-xs">Working…</p>}
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
    </DialogContent></Dialog>;
}
