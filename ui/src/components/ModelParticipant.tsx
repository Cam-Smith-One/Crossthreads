import { useEffect, useRef, useState } from "react";
import { Boxes, Plus } from "lucide-react";
import { configureRoomProvider, getRooms, type RoomView, getRoomProviderModels, getRoomProviders, postToRoom, sendProviderTurn, type RoomProvider, type RoomProviderId } from "@/api";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

import { isRepositoryProject } from "@/lib/workspace";

export const PROVIDERS: Record<RoomProviderId, string> = { openrouter: "OpenRouter", vercel: "Vercel AI Gateway", local: "Local model" };
const LOCAL_BASE = "http://127.0.0.1:11434/v1";

export function ModelParticipant({ room, onSaved }: { room?: string; onSaved?: (models: RoomProvider[], picked: RoomProvider) => void }) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<RoomProviderId>("openrouter");
  const [profiles, setProfiles] = useState<RoomProvider[]>([]);
  const [model, setModel] = useState("");
  const [base, setBase] = useState(LOCAL_BASE);
  const [key, setKey] = useState("");
  const [catalog, setCatalog] = useState<string[]>([]);
  const [destination, setDestination] = useState("");
  const [projects,setProjects] = useState<RoomView[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const request = useRef({ payload: "", id: "" });
  const profile = profiles.find(p => p.id === provider);
  const local = provider === "local";

  useEffect(() => {
    if (!open || room) return;
    let active = true;
    getRooms().then(rooms => {
      if (!active) return;
      const choices = rooms.filter(r => isRepositoryProject(r.room));
      setProjects(choices);
      setDestination(current => choices.some(r => r.room === current) ? current : choices.length === 1 ? choices[0].room : "");
    }).catch(() => { if (active) { setProjects([]); setDestination(""); setError("Could not load projects. Reopen this dialog to retry."); } });
    return () => { active = false; };
  }, [open,room]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setBusy("Loading…");
    getRoomProviders().then(r => { if (active) setProfiles(r.providers); })
      .catch(e => { if (active) setError(String(e)); })
      .finally(() => { if (active) setBusy(""); });
    return () => { active = false; };
  }, [open]);

  useEffect(() => {
    setModel(profile?.model || "");
    setBase(profile?.base_url || LOCAL_BASE);
    setKey("");
    setCatalog([]);
  }, [profile?.id, profile?.model, profile?.base_url, provider]);

  async function remove() {
    setBusy("Removing saved model…"); setError("");
    try {
      const result = await configureRoomProvider(provider, "", undefined, "");
      setProfiles(result.providers);
      setModel(""); setKey(""); setSaved(false);
      onSaved?.(result.providers, result.providers.find(p => p.id === provider)!);
    } catch (e) { setError(String(e)); }
    finally { setBusy(""); }
  }

  async function listModels() {
    setBusy("Loading models…"); setError("");
    try {
      const result = await getRoomProviderModels(provider, local ? base.trim() : undefined);
      setCatalog(result.models);
      if (!result.models.length) setError("The server returned no models. Load a model on the server or enter its exact ID.");
    } catch (e) { setError(String(e)); }
    finally { setBusy(""); }
  }

  async function save(andSend: boolean) {
    setBusy(andSend ? "Waiting for reply…" : "Saving model…"); setError("");
    try {
      const result = await configureRoomProvider(provider, model.trim(), local ? base.trim() : undefined, key.trim() || undefined);
      setKey("");
      const picked = result.providers.find(p => p.id === provider);
      if (!picked?.ready) throw new Error("Model settings saved. A credential or model ID is still required.");
      setProfiles(result.providers);
      if (andSend) {
        const payload = JSON.stringify([destination.trim(), picked.author, message.trim()]);
        if (request.current.payload !== payload) request.current = { payload, id: crypto.randomUUID() };
        const reply = await sendProviderTurn(provider, destination.trim(), message.trim(), request.current.id, picked.author);
        setOpen(false); setMessage(""); request.current = { payload: "", id: "" };
        window.location.hash = "/rooms/" + encodeURIComponent(reply.room) + "?voice=" + encodeURIComponent(reply.author);
      } else if (room) {
        await postToRoom(room, `I added ${picked.model} via ${PROVIDERS[picked.id]}. You can assign a question to ${picked.author} using crossthreads_handoff. Include the relevant context in the brief. I can send the assignment to the model from this project.`);
        onSaved?.(result.providers, picked);
        setOpen(false);
      } else { setSaved(true); }
    } catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { setBusy(""); }
  }

  return <Dialog open={open} onOpenChange={v => { if (busy && open) return; setOpen(v); setError(""); setSaved(false); if (!v) setKey(""); }}>
    <DialogTrigger asChild><Button type="button" size={room ? "sm" : "default"} variant="outline" className={room ? "" : "desk-secondary"}>{room ? <Plus /> : <Boxes />}Add a model</Button></DialogTrigger>
    <DialogContent onChange={() => setSaved(false)}>
      <DialogHeader><DialogTitle>Add a model</DialogTitle><DialogDescription>Use a gateway or a local model for text, voice and specialist replies. Settings apply on this computer.</DialogDescription></DialogHeader>
      <label className="desk-field">Provider<NativeSelect value={provider} disabled={!!busy} onChange={e => { setProvider(e.target.value as RoomProviderId); setError(""); setSaved(false); }}>
        {Object.entries(PROVIDERS).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
      </NativeSelect></label>
      {local && <label className="desk-field">Local API base URL<Input value={base} onChange={e => { setBase(e.target.value); setCatalog([]); }} disabled={!!busy} placeholder={LOCAL_BASE} /></label>}
      <div className="desk-field"><label htmlFor="provider-model">Model ID</label><div className="flex gap-2">
        <Input id="provider-model" list="provider-model-list" value={model} disabled={!!busy} onChange={e => setModel(e.target.value)} placeholder={local ? "Model loaded on your server" : "provider/model"} />
        <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={listModels}>Find models</Button>
      </div><datalist id="provider-model-list">{catalog.map(id => <option key={id} value={id} />)}</datalist>
        {catalog.length > 0 && <NativeSelect aria-label="Available models" value={catalog.includes(model) ? model : ""} onChange={e => setModel(e.target.value)}>
          <option value="">Choose from {catalog.length} models</option>{catalog.map(id => <option key={id}>{id}</option>)}
        </NativeSelect>}
      </div>
      <label className="desk-field">{profile?.has_key ? "Replace API key (optional)" : local ? "API key (if required)" : "API key"}
        <Input type="password" autoComplete="off" value={key} disabled={!!busy} onChange={e => setKey(e.target.value)} placeholder={profile?.has_key ? "Credential already configured" : "Stored by the local daemon"} />
      </label>
      {!room && <div className="grid gap-3 border-t pt-3">
        <label className="desk-field">Project<NativeSelect value={destination} onChange={e=>setDestination(e.target.value)} disabled={!!busy || !projects.length}>
          <option value="">{projects.length ? "Choose a project" : "Connect a project to send a message"}</option>
          {projects.map(project=><option key={project.room} value={project.room}>{project.room}</option>)}
        </NativeSelect></label>
        <label className="desk-field">First message<Textarea value={message} onChange={e => setMessage(e.target.value)} disabled={!!busy} rows={2} /></label>
      </div>}
      <p className="text-xs text-muted-foreground">The model receives messages addressed to it and tasks you choose to send. Attach file excerpts or paste the project context the model needs. Adding it to a project shares its assignment address with the crew.</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {(saved || busy) && <p role="status" className="text-sm">{busy || "Model settings saved."}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant={room ? "default" : "outline"} disabled={!!busy || !model.trim()} onClick={() => save(false)}>{room ? "Use in this project" : "Save model"}</Button>
        {profile?.model && <Button type="button" variant="ghost" disabled={!!busy} onClick={remove}>Remove saved model</Button>}
        {!room && <Button type="button" disabled={!!busy || !model.trim() || !destination.trim() || !message.trim()} onClick={() => save(true)}>Send and open project</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}
