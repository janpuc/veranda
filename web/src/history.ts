import { recordVisitRemote, resolveApiUrl } from "./api";
import { isExtensionContext, loadExtensionConfig } from "./storage";
import type { AppItem, HistoryEntry } from "./types";

const LOCAL_HISTORY_KEY = "veranda.history.v2";

declare const chrome: {
  runtime?: {
    getURL: (path: string) => string;
  };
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

export function canonicalUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const p = u.pathname.replace(/\/+$/, "");
    return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${p}`;
  } catch {
    return raw.trim().replace(/\/+$/, "").toLowerCase();
  }
}

export function hostOfUrl(raw: string): string {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// Filters out noisy search-engine result pages from browser history suggestions
export function isSearchResultUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    const hasQ = u.searchParams.has("q") || u.searchParams.has("query");
    if (!hasQ) return false;
    if (path === "/search" || path === "/search/" || path === "/go") return true;
    if (host.includes("duckduckgo.com") && path === "/") return true;
    if (host.startsWith("search.")) return true;
    return false;
  } catch {
    return false;
  }
}

// Resolves a fast favicon URL for any history, bookmark, or bang destination
export function faviconUrlFor(rawUrl: string, apps: AppItem[]): string {
  const canon = canonicalUrl(rawUrl);
  const host = hostOfUrl(rawUrl);
  if (host) {
    const matched = apps.find((a) => canonicalUrl(a.url) === canon || hostOfUrl(a.url) === host);
    if (matched?.iconUrl) return matched.iconUrl;
  }

  // Chromium Manifest V3 zero-network local favicon API
  if (
    window.location.protocol === "chrome-extension:" &&
    typeof chrome !== "undefined" &&
    chrome?.runtime?.getURL &&
    /^https?:\/\//i.test(rawUrl)
  ) {
    return chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(rawUrl)}&size=32`);
  }

  if (host) {
    return resolveApiUrl(`/api/favicon?host=${encodeURIComponent(host)}`);
  }
  return "";
}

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
    const key = canonicalUrl(item.url);
    const prev = byUrl.get(key);
    if (!prev) {
      byUrl.set(key, { ...item });
      continue;
    }
    const newer = (item.lastVisitedAt || "") > (prev.lastVisitedAt || "") ? item.lastVisitedAt : prev.lastVisitedAt;
    byUrl.set(key, {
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
  const key = canonicalUrl(input.url);
  const prev = current.find((e) => canonicalUrl(e.url) === key);
  const entry: HistoryEntry = {
    url: input.url,
    appId: input.appId || prev?.appId,
    title,
    host,
    iconUrl: input.iconUrl || prev?.iconUrl,
    visitCount: (prev?.visitCount || 0) + 1,
    lastVisitedAt: now,
  };
  const next = [entry, ...current.filter((e) => canonicalUrl(e.url) !== key)].slice(0, 200);
  saveLocalHistory(next);
  recordVisitRemote(entry);
  return next;
}

function extApi() {
  const g = globalThis as unknown as { browser?: typeof chrome; chrome?: typeof chrome };
  return g.browser || g.chrome;
}

export async function hasBrowserHistoryPermission(): Promise<boolean> {
  const api = extApi();
  if (!isExtensionContext() || !api?.permissions) return false;
  try {
    return await api.permissions.contains({ permissions: ["history", "bookmarks"] });
  } catch {
    return false;
  }
}

export async function requestBrowserHistoryPermission(): Promise<boolean> {
  const api = extApi();
  if (!isExtensionContext() || !api?.permissions) return false;
  try {
    return await api.permissions.request({ permissions: ["history", "bookmarks"] });
  } catch {
    return false;
  }
}

export async function recentBrowserAppVisits(apps: AppItem[]): Promise<HistoryEntry[]> {
  const api = extApi();
  if (!isExtensionContext() || !api?.history || !loadExtensionConfig().browserHistoryEnabled || apps.length === 0) {
    return [];
  }
  const byCanon = new Map(apps.map((a) => [canonicalUrl(a.url), a]));
  const byHost = new Map<string, AppItem>();
  for (const a of apps) {
    const h = hostOfUrl(a.url);
    if (h && !byHost.has(h)) byHost.set(h, a);
  }
  try {
    const items = await api.history.search({
      text: "",
      maxResults: 1000,
      startTime: Date.now() - 14 * 24 * 60 * 60 * 1000,
    });
    const out: HistoryEntry[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      if (!it.url || !/^https?:\/\//i.test(it.url) || isSearchResultUrl(it.url)) continue;
      const app = byCanon.get(canonicalUrl(it.url)) || byHost.get(hostOfUrl(it.url));
      if (!app || seen.has(app.id)) continue;
      seen.add(app.id);
      out.push({
        url: app.url,
        appId: app.id,
        title: app.name,
        host: hostOfUrl(app.url),
        iconUrl: app.iconUrl,
        visitCount: it.visitCount || 1,
        lastVisitedAt: it.lastVisitTime ? new Date(it.lastVisitTime).toISOString() : new Date().toISOString(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export async function searchBrowserHistory(query: string): Promise<HistoryEntry[]> {
  const api = extApi();
  if (!isExtensionContext() || !api) return [];
  if (!loadExtensionConfig().browserHistoryEnabled) return [];
  const results: HistoryEntry[] = [];
  const seen = new Set<string>();

  try {
    if (api.history) {
      const items = await api.history.search({ text: query, maxResults: 12, startTime: 0 });
      for (const it of items) {
        if (!it.url || !/^https?:\/\//i.test(it.url) || isSearchResultUrl(it.url)) continue;
        const key = canonicalUrl(it.url);
        if (seen.has(key)) continue;
        seen.add(key);
        const host = hostOfUrl(it.url);
        results.push({
          url: it.url,
          title: it.title || host || it.url,
          host,
          visitCount: it.visitCount || 1,
          lastVisitedAt: it.lastVisitTime ? new Date(it.lastVisitTime).toISOString() : new Date().toISOString(),
        });
        if (results.length >= 6) break;
      }
    }
    if (api.bookmarks) {
      const bms = await api.bookmarks.search(query);
      for (const bm of bms.slice(0, 6)) {
        if (!bm.url || !/^https?:\/\//i.test(bm.url) || isSearchResultUrl(bm.url)) continue;
        const key = canonicalUrl(bm.url);
        if (seen.has(key)) continue;
        seen.add(key);
        const host = hostOfUrl(bm.url);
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
