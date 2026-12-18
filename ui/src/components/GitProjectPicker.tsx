import { useEffect, useRef, useState } from "react";
import { FolderOpen, GitBranch } from "lucide-react";
import { chooseProjectFolder, cloneGitRepository, gitCheckouts, gitHubRepositories } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

const SAVED = "ct-git-checkouts-v1";
function remembered(): string[] {
  try {
    const paths = JSON.parse(localStorage.getItem(SAVED) || "[]");
    return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === "string").slice(0, 20) : [];
  } catch { return []; }
}
export function rememberGitCandidate(path: string) {
  try { localStorage.setItem(SAVED, JSON.stringify([path, ...remembered().filter(p => p !== path)].slice(0, 20))); }
  catch { /* The checkout remains usable when browser storage is disabled. */ }
}

export function GitProjectPicker({ onSelect, disabled = false, onBusyChange }: {
  onSelect: (path: string) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [checkouts, setCheckouts] = useState<string[]>([]);
  const [source, setSource] = useState("");
  const [github, setGithub] = useState<string[] | null>(null);
  const [nextPage, setNextPage] = useState<number | null>(1);
  const [repo, setRepo] = useState("");
  const [remote, setRemote] = useState("");
  const [parent, setParent] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const lock = useRef(false);

  useEffect(() => {
    let active = true;
    gitCheckouts(remembered()).then(r => { if (active) setCheckouts(r.folders); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const cloning = source === "url" || source === "github";
  const url = source === "github" && repo ? "https://github.com/" + repo + ".git" : remote.trim();

  function selectCheckout(path: string) {
    rememberGitCandidate(path);
    setCheckouts(list => [path, ...list.filter(p => p !== path)]);
    setSource("local:" + path);
    onSelect(path);
  }

  async function operate(label: string, fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    onBusyChange?.(true);
    setBusy(label);
    setError("");
    try { await fn(); }
    catch (e) { setError(String(e).replace(/^Error:\s*/, "")); }
    finally { lock.current = false; setBusy(""); onBusyChange?.(false); }
  }

  function loadGithub(page = 1) {
    void operate("Loading repositories…", async () => {
      const result = await gitHubRepositories(page);
      setGithub(previous => page === 1 ? result.repositories : [...new Set([...(previous ?? []), ...result.repositories])]);
      setNextPage(result.repositories.length === 100 ? page + 1 : null);
      if (page === 1) setRepo(result.repositories[0] ?? "");
    });
  }

  function change(value: string) {
    setError("");
    if (value.startsWith("local:")) return selectCheckout(value.slice(6));
    onSelect("");
    setSource(value);
    if (value === "github" && !github) loadGithub();
  }

  return <div className="space-y-2">
    <label className="desk-field">Git repository
      <NativeSelect aria-label="Git repository" value={source} disabled={disabled || !!busy} onChange={e => change(e.target.value)}>
        <option value="">Select a repository…</option>
        {checkouts.length > 0 && <optgroup label="Local checkouts">
          {checkouts.map(p => <option key={p} value={"local:" + p}>{p}</option>)}
        </optgroup>}
        <option value="github">Browse GitHub repositories…</option>
        <option value="url">Clone a Git URL…</option>
      </NativeSelect>
    </label>
    {cloning && <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
      {source === "github" ? <>
        {github && github.length > 0 && <label className="desk-field">GitHub repository
          <NativeSelect aria-label="GitHub repository" value={repo} disabled={disabled || !!busy} onChange={e => setRepo(e.target.value)}>
            {github.map(name => <option key={name} value={name}>{name}</option>)}
          </NativeSelect>
        </label>}
        {nextPage && nextPage > 1 && <Button type="button" size="sm" variant="ghost" disabled={disabled || !!busy} onClick={() => loadGithub(nextPage)}>Load more repositories</Button>}
        {github?.length === 0 && <p className="text-xs text-muted-foreground">This GitHub account returned no repositories.</p>}
        {(!github || !github.length) && !busy && <Button type="button" size="sm" variant="outline" onClick={() => loadGithub()} disabled={disabled}>Reload repositories</Button>}
      </> : <label className="desk-field">Repository URL
        <Input value={remote} disabled={disabled || !!busy} onChange={e => setRemote(e.target.value)} placeholder="https://github.com/owner/project.git" />
      </label>}
      <label className="desk-field">Clone into parent folder
        <Input value={parent} disabled={disabled || !!busy} onChange={e => setParent(e.target.value)} placeholder="Absolute folder path on this computer" />
      </label>
      <div className="flex flex-wrap gap-2">
        {/Mac/i.test(navigator.platform) && <Button type="button" variant="outline" size="sm" disabled={disabled || !!busy}
          onClick={() => void operate("Choosing folder…", async () => { const path = await chooseProjectFolder(); if (path) setParent(path); })}>
          <FolderOpen /> Choose parent folder
        </Button>}
        <Button type="button" size="sm" disabled={disabled || !!busy || !parent.trim() || !url || (source === "github" && !repo)}
          onClick={() => void operate("Cloning repository…", async () => {
            const result = await cloneGitRepository(url, parent.trim());
            selectCheckout(result.folder);
          })}><GitBranch />Clone and select</Button>
      </div>
    </div>}
    {busy && <p role="status" className="text-xs text-muted-foreground">{busy}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}
