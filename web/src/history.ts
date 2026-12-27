import { recordVisitRemote, resolveApiUrl, syncHistoryBatch } from "./api";
import { isExtensionContext, isPrivateContext, loadExtensionConfig } from "./storage";
import type { AppItem, HistoryEntry } from "./types";

const LOCAL_HISTORY_KEY = "veranda.history.v2";
const HISTORY_SYNC_AT_KEY = "veranda.history.lastSyncAt";
const HISTORY_SYNC_INTERVAL_MS = 10 * 60 * 1000;
const LOCAL_HISTORY_MAX = 400;

interface BookmarkNode {
  url?: string;
  title?: string;
  children?: BookmarkNode[];
}

declare const chrome: {
  runtime?: {
    getURL: (path: string) => string;
  };
  permissions?: {
    contains: (perms: { permissions: string[] }) => Promise<boolean>;
    request: (perms: { permissions: string[] }) => Promise<boolean>;
  };
  history?: {
    search: (q: { text: string; maxResults?: number; startTime?: number }) => Promise<
      Array<{ url?: string; title?: string; visitCount?: number; lastVisitTime?: number }>
    >;
  };
  bookmarks?: {
    search: (query: string) => Promise<Array<{ url?: string; title?: string }>>;
    getTree?: () => Promise<BookmarkNode[]>;
  };
} | undefined;

const AUTH_HOST_RE = /^(?:accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|auth\.|id\.|sso\.|oauth\.)/i;
const AUTH_PATH_RE = /\/(?:oauth2?|auth|login|signin|sign-in|logout|callback|sso|authorize|saml|oidc)(?:\/|$)/i;
const SENSITIVE_PARAM_RE = /^(?:token|access_token|id_token|code|state|secret|password|passwd|key|api_key|session|sid|sig|auth)$/i;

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
    const hasQ = u.searchParams.has("q") || u.searchParams.has("query") || u.searchParams.has("p");
    if (!hasQ) return false;
    if (path === "/search" || path === "/search/" || path === "/go" || path === "/results") return true;
    if (host.includes("duckduckgo.com") && path === "/") return true;
    if (host.startsWith("search.")) return true;
    return false;
  } catch {
    return false;
  }
}

// Sanitizes a browser history URL before local indexing or server sync:
// strips query/hash, skips auth/OAuth/search/sensitive URLs and private IPs (unless known app)
export function sanitizeBrowserUrl(raw: string, appHosts?: Set<string>): { url: string; rootUrl: string; host: string; isRoot: boolean } | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (isSearchResultUrl(raw)) return null;

    const host = u.hostname.toLowerCase();
    if (!host) return null;

    const isKnownApp = Boolean(appHosts && appHosts.has(host));
    if (!isKnownApp) {
      if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return null;
      if (AUTH_HOST_RE.test(host) || AUTH_PATH_RE.test(u.pathname)) return null;
      for (const k of u.searchParams.keys()) {
        if (SENSITIVE_PARAM_RE.test(k)) return null;
      }
    }

    const origin = `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}`;
    const cleanPath = u.pathname.replace(/\/+$/, "");
    const cleanUrl = cleanPath ? `${origin}${cleanPath}` : origin;
    return { url: cleanUrl, rootUrl: origin, host, isRoot: !cleanPath };
  } catch {
    return null;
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
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(entries.slice(0, LOCAL_HISTORY_MAX)));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalHistory(): void {
  try {
    localStorage.removeItem(LOCAL_HISTORY_KEY);
    localStorage.removeItem(HISTORY_SYNC_AT_KEY);
  } catch {
    // Ignore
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
    .slice(0, LOCAL_HISTORY_MAX);
}

export function recordVisit(
  current: HistoryEntry[],
  input: { url: string; appId?: string; title?: string; iconUrl?: string }
): HistoryEntry[] {
  if (isPrivateContext()) return current;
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
  const next = [entry, ...current.filter((e) => canonicalUrl(e.url) !== key)].slice(0, LOCAL_HISTORY_MAX);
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

function flattenBookmarks(nodes: BookmarkNode[], out: Array<{ url: string; title: string }>): void {
  for (const n of nodes) {
    if (n.url) out.push({ url: n.url, title: n.title || "" });
    if (n.children) flattenBookmarks(n.children, out);
  }
}

function cleanSiteTitle(rawTitle: string, host: string): string {
  const t = (rawTitle || "").trim();
  if (!t) return host.replace(/^www\./, "");
  return t.length > 72 ? t.slice(0, 72).trim() : t;
}

// Aggregates browser history (90 days) and bookmarks into top frecency roots, frequent subpages, and visited apps
export async function collectBrowserTopSites(apps: AppItem[]): Promise<HistoryEntry[]> {
  const api = extApi();
  if (!isExtensionContext() || !api || !loadExtensionConfig().browserHistoryEnabled) {
    return [];
  }

  const byCanon = new Map(apps.map((a) => [canonicalUrl(a.url), a]));
  const byHost = new Map<string, AppItem>();
  const appHosts = new Set<string>();
  for (const a of apps) {
    const h = hostOfUrl(a.url);
    if (h) {
      appHosts.add(h);
      if (!byHost.has(h)) byHost.set(h, a);
    }
  }

  interface AggItem {
    entry: HistoryEntry;
    isRoot: boolean;
    isBookmark: boolean;
    isApp: boolean;
  }
  const agg = new Map<string, AggItem>();

  const upsert = (
    url: string,
    host: string,
    title: string,
    visits: number,
    lastISO: string,
    opts: { isRoot: boolean; isBookmark?: boolean; app?: AppItem }
  ) => {
    const key = canonicalUrl(url);
    const prev = agg.get(key);
    if (!prev) {
      agg.set(key, {
        entry: {
          url,
          appId: opts.app?.id,
          title: opts.app?.name || cleanSiteTitle(title, host),
          host,
          iconUrl: opts.app?.iconUrl,
          visitCount: Math.max(1, visits),
          lastVisitedAt: lastISO,
        },
        isRoot: opts.isRoot,
        isBookmark: Boolean(opts.isBookmark),
        isApp: Boolean(opts.app),
      });
      return;
    }
    prev.entry.visitCount = opts.isRoot
      ? prev.entry.visitCount + Math.max(1, visits)
      : Math.max(prev.entry.visitCount, Math.max(1, visits));
    if (lastISO > prev.entry.lastVisitedAt) prev.entry.lastVisitedAt = lastISO;
    if (opts.app) {
      prev.entry.appId = opts.app.id;
      prev.entry.title = opts.app.name;
      prev.entry.iconUrl = opts.app.iconUrl;
      prev.isApp = true;
    } else if (opts.isRoot && title && prev.entry.title === host.replace(/^www\./, "")) {
      prev.entry.title = cleanSiteTitle(title, host);
    }
    if (opts.isBookmark) prev.isBookmark = true;
  };

  try {
    if (api.history) {
      const items = await api.history.search({
        text: "",
        maxResults: 2500,
        startTime: Date.now() - 90 * 24 * 60 * 60 * 1000,
      });
      for (const it of items) {
        if (!it.url) continue;
        const clean = sanitizeBrowserUrl(it.url, appHosts);
        if (!clean) continue;
        const lastISO = it.lastVisitTime ? new Date(it.lastVisitTime).toISOString() : new Date().toISOString();
        const count = Math.max(1, it.visitCount || 1);
        const app = byCanon.get(canonicalUrl(clean.url)) || byHost.get(clean.host);

        if (app) {
          upsert(app.url, hostOfUrl(app.url) || clean.host, app.name, count, lastISO, { isRoot: true, app });
          continue;
        }

        // Always aggregate onto the clean site root so typing a domain prefix finds it immediately
        upsert(clean.rootUrl, clean.host, clean.isRoot ? it.title || "" : "", count, lastISO, { isRoot: true });

        // Also keep frequently visited clean subpages (e.g. specific repos or dashboards)
        if (!clean.isRoot && count >= 3) {
          upsert(clean.url, clean.host, it.title || "", count, lastISO, { isRoot: false });
        }
      }
    }

    if (api.bookmarks) {
      const flat: Array<{ url: string; title: string }> = [];
      if (api.bookmarks.getTree) {
        const tree = await api.bookmarks.getTree();
        flattenBookmarks(tree || [], flat);
      } else {
        const list = await api.bookmarks.search("");
        for (const b of list || []) {
          if (b.url) flat.push({ url: b.url, title: b.title || "" });
        }
      }
      const nowISO = new Date().toISOString();
      for (const bm of flat.slice(0, 300)) {
        const clean = sanitizeBrowserUrl(bm.url, appHosts);
        if (!clean) continue;
        const app = byCanon.get(canonicalUrl(clean.url)) || byHost.get(clean.host);
        upsert(clean.url, clean.host, bm.title, 4, nowISO, { isRoot: clean.isRoot, isBookmark: true, app });
      }
    }
  } catch {
    return [];
  }

  const now = Date.now();
  return Array.from(agg.values())
    .map((item) => {
      const ageDays = Math.max(0, now - Date.parse(item.entry.lastVisitedAt || "")) / 86400000;
      const score =
        Math.log2(item.entry.visitCount + 1) * 14 +
        24 / (1 + ageDays / 14) +
        (item.isApp ? 30 : 0) +
        (item.isRoot ? 10 : 0) +
        (item.isBookmark ? 12 : 0);
      return { entry: item.entry, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 250)
    .map((x) => x.entry);
}

export async function syncBrowserHistory(
  apps: AppItem[],
  currentHistory: HistoryEntry[],
  force = false
): Promise<{ merged: HistoryEntry[]; collected: number; syncedRemote: number | null }> {
  if (isPrivateContext()) {
    return { merged: currentHistory, collected: 0, syncedRemote: null };
  }
  const collected = await collectBrowserTopSites(apps);
  if (collected.length === 0) {
    return { merged: currentHistory, collected: 0, syncedRemote: null };
  }

  const merged = mergeHistory(currentHistory, collected);
  saveLocalHistory(merged);

  const cfg = loadExtensionConfig();
  if (!cfg.serverUrl || cfg.syncHistoryToServer === false) {
    return { merged, collected: collected.length, syncedRemote: null };
  }

  let lastSyncAt = 0;
  try {
    lastSyncAt = Number(localStorage.getItem(HISTORY_SYNC_AT_KEY) || "0");
  } catch {}
  if (!force && Date.now() - lastSyncAt < HISTORY_SYNC_INTERVAL_MS) {
    return { merged, collected: collected.length, syncedRemote: null };
  }

  const syncedRemote = await syncHistoryBatch(collected);
  if (syncedRemote !== null) {
    try {
      localStorage.setItem(HISTORY_SYNC_AT_KEY, String(Date.now()));
    } catch {}
  }
  return { merged, collected: collected.length, syncedRemote };
}

export async function searchBrowserHistory(query: string): Promise<HistoryEntry[]> {
  const api = extApi();
  if (!isExtensionContext() || !api) return [];
  if (!loadExtensionConfig().browserHistoryEnabled) return [];
  const qLower = query.trim().toLowerCase();
  const results: Array<{ entry: HistoryEntry; score: number }> = [];
  const seen = new Set<string>();
  const now = Date.now();

  try {
    if (api.history) {
      const items = await api.history.search({ text: query, maxResults: 40, startTime: 0 });
      for (const it of items) {
        if (!it.url || !/^https?:\/\//i.test(it.url) || isSearchResultUrl(it.url)) continue;
        const key = canonicalUrl(it.url);
        if (seen.has(key)) continue;
        seen.add(key);
        const host = hostOfUrl(it.url);
        const cleanHost = host.replace(/^www\./, "");
        const count = it.visitCount || 1;
        const lastISO = it.lastVisitTime ? new Date(it.lastVisitTime).toISOString() : new Date().toISOString();
        const ageDays = Math.max(0, now - (it.lastVisitTime || now)) / 86400000;
        const score =
          (cleanHost.startsWith(qLower) ? 40 : 0) +
          Math.log2(count + 1) * 10 +
          18 / (1 + ageDays / 10);
        results.push({
          entry: {
            url: it.url,
            title: it.title || host || it.url,
            host,
            visitCount: count,
            lastVisitedAt: lastISO,
          },
          score,
        });
      }
    }
    if (api.bookmarks) {
      const bms = await api.bookmarks.search(query);
      for (const bm of bms.slice(0, 10)) {
        if (!bm.url || !/^https?:\/\//i.test(bm.url) || isSearchResultUrl(bm.url)) continue;
        const key = canonicalUrl(bm.url);
        if (seen.has(key)) continue;
        seen.add(key);
        const host = hostOfUrl(bm.url);
        results.push({
          entry: {
            url: bm.url,
            title: bm.title || host || bm.url,
            host,
            visitCount: 3,
            lastVisitedAt: new Date().toISOString(),
          },
          score: 25,
        });
      }
    }
  } catch {
    // Permission not granted or unsupported API
  }
  return results
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .map((x) => x.entry);
}
