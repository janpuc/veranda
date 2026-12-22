import { recordVisitRemote } from "./api";
import { isExtensionContext, loadExtensionConfig } from "./storage";
import type { HistoryEntry } from "./types";

const LOCAL_HISTORY_KEY = "veranda.history.v2";

declare const chrome: {
  permissions?: {
    contains: (perms: { permissions: string[] }) => Promise<boolean>;
    request: (perms: { permissions: string[] }) => Promise<boolean>;
  };
  history?: {
    search: (q: { text: string; maxResults?: number; startTime?: number }) => Promise<Array<{ url?: string; title?: string; visitCount?: number; lastVisitTime?: number }>>;
  };
  bookmarks?: {
    search: (query: string) => Promise<Array<{ url?: string; title?: string }>>;
  };
} | undefined;

export function loadLocalHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(LOCAL_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveLocalHistory(entries: HistoryEntry[]): void {
  try {
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(entries.slice(0, 200)));
  } catch {
    // Ignore storage quota errors
  }
}

export function mergeHistory(local: HistoryEntry[], remote: HistoryEntry[]): HistoryEntry[] {
  const byUrl = new Map<string, HistoryEntry>();
  for (const item of [...remote, ...local]) {
    if (!item.url) continue;
    const prev = byUrl.get(item.url);
    if (!prev) {
      byUrl.set(item.url, { ...item });
      continue;
    }
    const newer = (item.lastVisitedAt || "") > (prev.lastVisitedAt || "") ? item.lastVisitedAt : prev.lastVisitedAt;
    byUrl.set(item.url, {
      url: item.url,
      appId: item.appId || prev.appId,
      title: item.title || prev.title,
      host: item.host || prev.host,
      iconUrl: item.iconUrl || prev.iconUrl,
      visitCount: Math.max(item.visitCount || 1, prev.visitCount || 1),
      lastVisitedAt: newer,
    });
  }
  return Array.from(byUrl.values())
    .sort((a, b) => (b.lastVisitedAt || "").localeCompare(a.lastVisitedAt || ""))
    .slice(0, 200);
}

export function recordVisit(
  current: HistoryEntry[],
  input: { url: string; appId?: string; title?: string; iconUrl?: string }
): HistoryEntry[] {
  let host = "";
  try {
    host = new URL(input.url).hostname;
  } catch {
    host = input.url;
  }
  const now = new Date().toISOString();
  const title = (input.title || host || input.url).trim();
  const prev = current.find((e) => e.url === input.url);
  const entry: HistoryEntry = {
    url: input.url,
    appId: input.appId || prev?.appId,
    title,
    host,
    iconUrl: input.iconUrl || prev?.iconUrl,
    visitCount: (prev?.visitCount || 0) + 1,
    lastVisitedAt: now,
  };
  const next = [entry, ...current.filter((e) => e.url !== input.url)].slice(0, 200);
  saveLocalHistory(next);
  recordVisitRemote(entry);
  return next;
}

export async function hasBrowserHistoryPermission(): Promise<boolean> {
  if (!isExtensionContext() || typeof chrome === "undefined" || !chrome?.permissions) return false;
  try {
    return await chrome.permissions.contains({ permissions: ["history", "bookmarks"] });
  } catch {
    return false;
  }
}

export async function requestBrowserHistoryPermission(): Promise<boolean> {
  if (!isExtensionContext() || typeof chrome === "undefined" || !chrome?.permissions) return false;
  try {
    return await chrome.permissions.request({ permissions: ["history", "bookmarks"] });
  } catch {
    return false;
  }
}

export async function searchBrowserHistory(query: string): Promise<HistoryEntry[]> {
  if (!isExtensionContext() || typeof chrome === "undefined") return [];
  if (!loadExtensionConfig().browserHistoryEnabled) return [];
  const results: HistoryEntry[] = [];
  const seen = new Set<string>();

  try {
    if (chrome?.history) {
      const items = await chrome.history.search({ text: query, maxResults: 6, startTime: 0 });
      for (const it of items) {
        if (!it.url || !/^https?:\/\//i.test(it.url) || seen.has(it.url)) continue;
        seen.add(it.url);
        let host = "";
        try {
          host = new URL(it.url).hostname;
        } catch {}
        results.push({
          url: it.url,
          title: it.title || host || it.url,
          host,
          visitCount: it.visitCount || 1,
          lastVisitedAt: it.lastVisitTime ? new Date(it.lastVisitTime).toISOString() : new Date().toISOString(),
        });
      }
    }
    if (chrome?.bookmarks) {
      const bms = await chrome.bookmarks.search(query);
      for (const bm of bms.slice(0, 4)) {
        if (!bm.url || !/^https?:\/\//i.test(bm.url) || seen.has(bm.url)) continue;
        seen.add(bm.url);
        let host = "";
        try {
          host = new URL(bm.url).hostname;
        } catch {}
        results.push({
          url: bm.url,
          title: bm.title || host || bm.url,
          host,
          visitCount: 2,
          lastVisitedAt: new Date().toISOString(),
        });
      }
    }
  } catch {
    // Permission not granted or unsupported API
  }
  return results;
}
