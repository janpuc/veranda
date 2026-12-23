import { getCachedETag, isExtensionContext, loadExtensionConfig, setCachedETag } from "./storage";
import type { AISource, APITokenItem, BookmarkItem, HistoryEntry, Prefs, Tone, VerandaState } from "./types";

export interface StateFetchResult {
  status: "ok" | "not_modified" | "unauthorized" | "offline" | "unconfigured";
  state?: VerandaState;
  loginUrl?: string;
}

export function resolveApiUrl(path: string): string {
  if (/^(https?:\/\/|blob:|\.\/|chrome-extension:\/\/|moz-extension:\/\/|safari-web-extension:\/\/|data:)/.test(path)) {
    return path;
  }
  if (isExtensionContext()) {
    const ext = loadExtensionConfig();
    return ext.serverUrl ? ext.serverUrl + path : "";
  }
  return path;
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (isExtensionContext()) {
    const ext = loadExtensionConfig();
    if (ext.token) headers["Authorization"] = `Bearer ${ext.token}`;
  }
  return headers;
}

function fetchCredentials(): RequestCredentials {
  return isExtensionContext() ? "omit" : "same-origin";
}

interface ApiRequestOpts {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  keepalive?: boolean;
  signal?: AbortSignal;
}

async function apiFetch(path: string, opts: ApiRequestOpts = {}): Promise<Response | null> {
  const url = resolveApiUrl(path);
  if (!url) return null;
  const extra: Record<string, string> = { ...(opts.headers || {}) };
  let body: string | undefined;
  if (opts.body !== undefined) {
    extra["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  try {
    return await fetch(url, {
      method: opts.method || "GET",
      headers: authHeaders(extra),
      credentials: fetchCredentials(),
      body,
      keepalive: opts.keepalive,
      signal: opts.signal,
    });
  } catch {
    return null;
  }
}

async function apiJSON<T>(path: string, opts: ApiRequestOpts = {}): Promise<T | null> {
  const res = await apiFetch(path, opts);
  if (!res || !res.ok) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function apiOk(path: string, opts: ApiRequestOpts = {}): Promise<boolean> {
  const res = await apiFetch(path, opts);
  return Boolean(res && res.ok);
}

export async function fetchState(): Promise<StateFetchResult> {
  if (!resolveApiUrl("/api/state.json")) {
    return { status: "unconfigured" };
  }
  const etag = getCachedETag();
  const res = await apiFetch("/api/state.json", {
    headers: etag ? { "If-None-Match": etag } : undefined,
  });
  if (!res) return { status: "offline" };
  if (res.status === 304) return { status: "not_modified" };
  if (res.status === 401) {
    let loginUrl = "/auth/login";
    try {
      const errBody = (await res.json()) as { loginUrl?: string };
      if (errBody.loginUrl) loginUrl = errBody.loginUrl;
    } catch {}
    return { status: "unauthorized", loginUrl };
  }
  if (!res.ok) return { status: "offline" };
  const newETag = res.headers.get("ETag");
  if (newETag) setCachedETag(newETag);
  try {
    return { status: "ok", state: (await res.json()) as VerandaState };
  } catch {
    return { status: "offline" };
  }
}

export const pushPrefs = (prefs: Prefs): Promise<Prefs | null> =>
  apiJSON<Prefs>("/api/prefs", { method: "PUT", body: prefs });

export function recordVisitRemote(entry: HistoryEntry): void {
  const url = resolveApiUrl("/api/history");
  if (!url) return;
  try {
    if (isExtensionContext()) {
      const ext = loadExtensionConfig();
      const g = globalThis as unknown as {
        browser?: { runtime?: { sendMessage?: (msg: unknown) => Promise<void> | void } };
        chrome?: { runtime?: { sendMessage?: (msg: unknown) => Promise<void> | void } };
      };
      const runtime = (g.browser || g.chrome)?.runtime;
      if (runtime?.sendMessage && ext.serverUrl) {
        const res = runtime.sendMessage({
          type: "veranda:recordVisit",
          serverUrl: ext.serverUrl,
          token: ext.token,
          entry,
        });
        if (res && typeof (res as Promise<void>).catch === "function") {
          void (res as Promise<void>).catch(() => {});
        }
        return;
      }
    }
    if (!isExtensionContext() && typeof navigator !== "undefined" && navigator.sendBeacon) {
      if (navigator.sendBeacon(url, new Blob([JSON.stringify(entry)], { type: "application/json" }))) return;
    }
    void apiFetch("/api/history", { method: "POST", body: entry, keepalive: true });
  } catch {}
}

export async function syncHistoryBatch(entries: HistoryEntry[]): Promise<number | null> {
  if (entries.length === 0) return 0;
  const data = await apiJSON<{ synced?: number }>("/api/history/sync", {
    method: "POST",
    body: { entries },
  });
  return typeof data?.synced === "number" ? data.synced : null;
}

export const clearHistoryRemote = (): Promise<boolean> =>
  apiOk("/api/history", { method: "DELETE" });

export async function streamAIAsk(
  query: string,
  onDelta: (chunk: string) => void,
  onSources?: (sources: AISource[]) => void,
  signal?: AbortSignal
): Promise<void> {
  const url = resolveApiUrl("/api/ai/ask");
  if (!url) throw new Error("Server not configured");

  const res = await fetch(url, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    credentials: fetchCredentials(),
    body: JSON.stringify({ query }),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error("Assistant unavailable");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") return;
      try {
        const parsed = JSON.parse(payload) as { delta?: string; sources?: AISource[] };
        if (parsed.sources && onSources) onSources(parsed.sources);
        if (parsed.delta) onDelta(parsed.delta);
      } catch {}
    }
  }
}

export const createNote = (text: string): Promise<boolean> =>
  apiOk("/api/notes", { method: "POST", body: { text } });

export const saveBookmarkUrl = (targetUrl: string): Promise<boolean> =>
  apiOk("/api/actions/bookmarks/save", { method: "POST", body: { url: targetUrl } });

export async function searchBookmarks(query: string): Promise<BookmarkItem[]> {
  const data = await apiJSON<{ bookmarks?: BookmarkItem[] }>(`/api/actions/bookmarks/search?q=${encodeURIComponent(query)}`);
  return data?.bookmarks || [];
}

export const triggerScene = (entityId: string): Promise<boolean> =>
  apiOk("/api/actions/scene", { method: "POST", body: { entityId } });

export async function executeCustomCommand(id: string, query: string): Promise<{ ok: boolean; toast?: string }> {
  const data = await apiJSON<{ toast?: string }>("/api/actions/command", { method: "POST", body: { id, query } });
  return data ? { ok: true, toast: data.toast } : { ok: false };
}

export async function listTokens(): Promise<APITokenItem[]> {
  const data = await apiJSON<{ tokens?: APITokenItem[] }>("/api/tokens");
  return data?.tokens || [];
}

export const createToken = (name: string): Promise<{ token: APITokenItem; plaintext: string } | null> =>
  apiJSON<{ token: APITokenItem; plaintext: string }>("/api/tokens", { method: "POST", body: { name } });

export const deleteToken = (id: string): Promise<boolean> =>
  apiOk(`/api/tokens/${encodeURIComponent(id)}`, { method: "DELETE" });

export async function logout(): Promise<void> {
  await apiFetch("/auth/logout", { method: "POST" });
}

const protectedImgCache = new Map<string, string>();
export async function resolveProtectedImageUrl(rawUrl: string): Promise<string> {
  if (!rawUrl || !rawUrl.startsWith("/api/")) return rawUrl;
  const full = resolveApiUrl(rawUrl);
  if (!isExtensionContext()) return full;
  const cached = protectedImgCache.get(full);
  if (cached) return cached;
  try {
    const res = await fetch(full, { headers: authHeaders(), credentials: "omit" });
    if (!res.ok) return "";
    const isFallback = res.headers.get("X-Veranda-Icon-Fallback") === "1";
    const objUrl = URL.createObjectURL(await res.blob());
    if (!isFallback) protectedImgCache.set(full, objUrl);
    return objUrl;
  } catch {
    return "";
  }
}

export async function analyzeImageTone(blobOrUrl: Blob | string): Promise<{ tone: Tone; themeColor: string }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    const objUrl = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no ctx");
        ctx.drawImage(img, 0, 0, 32, 32);
        const data = ctx.getImageData(0, 0, 32, 16).data;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        const count = data.length / 4;
        for (let i = 0; i < data.length; i += 4) {
          rSum += data[i];
          gSum += data[i + 1];
          bSum += data[i + 2];
        }
        const r = Math.round(rSum / count);
        const g = Math.round(gSum / count);
        const b = Math.round(bSum / count);
        const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const toHex = (n: number) => n.toString(16).padStart(2, "0");
        resolve({
          tone: luminance > 0.62 ? "light" : "dark",
          themeColor: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
        });
      } catch {
        resolve({ tone: "dark", themeColor: "#141a24" });
      } finally {
        if (typeof blobOrUrl !== "string") URL.revokeObjectURL(objUrl);
      }
    };
    img.onerror = () => {
      if (typeof blobOrUrl !== "string") URL.revokeObjectURL(objUrl);
      resolve({ tone: "dark", themeColor: "#141a24" });
    };
    img.src = objUrl;
  });
}
