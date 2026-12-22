import { useEffect, useState } from "react";
import * as B from "./backend";

// Library sync: ask the server to scan its music folders, wait for the scan,
// then reload. Module level, so it carries on when the menu is closed.

export const sync = { busy: false, pct: null as number | null, rev: 0 };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((f) => f());

export function useSync() {
  const [, set] = useState(0);
  useEffect(() => { const f = () => set((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return sync;
}

type Task = { Key: string; State: string; CurrentProgressPercentage?: number };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MAX_WAIT = 30 * 60 * 1000;

async function scan(): Promise<string> {
  const r = await B.api("/Library/Refresh", undefined, "POST");
  if (r.status === 403) {
    await B.latestAlbums(1); // throws if the server can't be reached
    return "Library reloaded. Only a Jellyfin admin can start a scan.";
  }
  if (!r.ok && r.status) throw new Error(r.error || "Sync failed");
  // No status means no answer: older servers only reply once the scan is done,
  // so a timeout is fine as long as the server still answers below.
  const end = Date.now() + MAX_WAIT;
  while (Date.now() < end) {
    await wait(2000);
    const t = await B.api<Task[]>("/ScheduledTasks");
    if (!t.ok) throw new Error(t.error || "Sync failed");
    const task = t.data?.find((x) => x.Key === "RefreshLibrary");
    if (!task || task.State === "Idle") return "Library synced";
    sync.pct = Math.round(task.CurrentProgressPercentage ?? 0);
    emit();
  }
  return "The server is still scanning. New music will show up when it's done.";
}

/** Returns the message to show, or null when a sync is already running. */
export async function syncLibrary(): Promise<string | null> {
  if (sync.busy) return null;
  sync.busy = true;
  sync.pct = null;
  emit();
  try {
    const msg = await scan();
    sync.rev++;
    return msg;
  } catch (e) {
    return String((e as Error)?.message || e);
  } finally {
    sync.busy = false;
    emit();
  }
}
