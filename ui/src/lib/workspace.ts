export function isRepositoryProject(room: string) {
  return room.includes("/") || /^(root|path):/.test(room);
}

export function workspaceLink(room: string, task: string) {
  return "#/rooms/" + encodeURIComponent(room) + "?task=" + encodeURIComponent(task);
}

/** The native daemon validates this checkout against the task's canonical room. */
export function projectCheckout(room: string): string | undefined {
  try {
    const saved = localStorage.getItem("ct-workspace-checkout:" + room);
    if (saved) return saved;
    const prefix = "ct-project-team:";
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix) && JSON.parse(localStorage.getItem(key) || "null")?.room === room)
        return key.slice(prefix.length);
    }
  } catch { /* The daemon can also resolve indexed checkouts. */ }
  return undefined;
}

export function rememberCheckout(room: string, project: string) {
  try { localStorage.setItem("ct-workspace-checkout:" + room, project); } catch { /* Optional browser storage. */ }
}
