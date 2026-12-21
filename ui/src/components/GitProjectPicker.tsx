import { useEffect, useRef, useState } from "react";
import { ArrowRight, FolderOpen, GitBranch } from "lucide-react";
import { chooseProjectFolder, cloneGitRepository, gitCheckouts, gitHubRepositories } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";

import { Segmented } from "@/components/common";

type Source = "local" | "github" | "url";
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

export function GitProjectPicker({ project, onSelect, onContinue, disabled = false, onBusyChange }: {
  project: string;
  onContinue: (path: string) => void | Promise<void>;
  onSelect: (path: string) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [checkouts, setCheckouts] = useState<string[]>([]);
  const [source, setSource] = useState<Source>("local");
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
  const url = source === "github" && repo ? "https://github.com/" + repo + ".git" : remote.trim();

  function selectCheckout(path: string) {
    rememberGitCandidate(path);
    setCheckouts(list => [path, ...list.filter(p => p !== path)]);
    setSource("local");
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
      if (page === 1) setRepo("");
    });
  }

  function change(value: Source) {
    setError("");
    setSource(value);
    if (value === "github" && !github) loadGithub();
  }

  const locked = disabled || !!busy;
  return <div className="min-w-0 space-y-4">
    <fieldset disabled={locked}>
      <Segmented<Source> label="Repository source" value={source} onChange={change} options={[
        {value:"local",label:"Local folder"}, {value:"github",label:"GitHub"}, {value:"url",label:"Git URL"},
      ]}/>
    </fieldset>
    {source === "local" ? <>
      <label className="desk-field min-w-0">Project folder
        <Input className="min-w-0" list="crew-folders" value={project} disabled={locked}
          onChange={e => onSelect(e.target.value)} placeholder="Path to a local Git checkout"/>
      </label>
      <datalist id="crew-folders">{checkouts.map(folder => <option value={folder} key={folder}/>)}</datalist>
      <div className="flex flex-wrap justify-between gap-2">
        {/Mac/i.test(navigator.platform) && <Button type="button" variant="outline" disabled={locked}
          onClick={() => void operate("Choosing folder…", async () => {
            const path = await chooseProjectFolder();
            if (path) selectCheckout(path);
          })}><FolderOpen/>Browse folders</Button>}
        <Button className="ml-auto" disabled={locked || !project.trim()} onClick={() => onContinue(project.trim())}>Choose agents<ArrowRight/></Button>
      </div>
    </> : <div className="min-w-0 space-y-3">
      {source === "github" ? <>
        {github && github.length > 0 && <label className="desk-field">GitHub repository
          <NativeSelect className="min-w-0 w-full" aria-label="GitHub repository" value={repo} disabled={disabled || !!busy} onChange={e => setRepo(e.target.value)}>
            <option value="">Choose a repository…</option>
            {github.map(name => <option key={name} value={name}>{name}</option>)}
          </NativeSelect>
        </label>}
        {nextPage && nextPage > 1 && <Button type="button" size="sm" variant="ghost" disabled={disabled || !!busy} onClick={() => loadGithub(nextPage)}>Load more repositories</Button>}
        {github?.length === 0 && <p className="text-xs text-muted-foreground">This GitHub account returned no repositories.</p>}
        {(!github || !github.length) && !busy && <Button type="button" size="sm" variant="outline" onClick={() => loadGithub()} disabled={disabled}>Reload repositories</Button>}
      </> : <label className="desk-field">Repository URL
        <Input value={remote} disabled={disabled || !!busy} onChange={e => setRemote(e.target.value)} placeholder="https://github.com/owner/project.git" />
      </label>}
      <label className="desk-field">Save in folder
        <Input value={parent} disabled={disabled || !!busy} onChange={e => setParent(e.target.value)} placeholder="Absolute folder path on this computer" />
      </label>
      <div className="flex flex-wrap justify-between gap-2">
        {/Mac/i.test(navigator.platform) && <Button type="button" variant="outline" size="sm" disabled={disabled || !!busy}
          onClick={() => void operate("Choosing folder…", async () => { const path = await chooseProjectFolder(); if (path) setParent(path); })}>
          <FolderOpen /> Browse folders
        </Button>}
        <Button type="button" className="ml-auto" disabled={disabled || !!busy || !parent.trim() || !url || (source === "github" && !repo)}
          onClick={() => void operate("Cloning repository…", async () => {
            const result = await cloneGitRepository(url, parent.trim());
            selectCheckout(result.folder);
            await onContinue(result.folder);
          })}><GitBranch />Clone and choose agents</Button>
      </div>
    </div>}
    {busy && <p role="status" className="text-xs text-muted-foreground">{busy}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>;
}
