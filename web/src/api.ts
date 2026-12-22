import { getCachedETag, isExtensionContext, loadExtensionConfig, setCachedETag } from "./storage";
import type { AISource, APITokenItem, BookmarkItem, HistoryEntry, NoteItem, Prefs, Tone, VerandaState } from "./types";

export interface StateFetchResult {
  status: "ok" | "not_modified" | "unauthorized" | "offline" | "unconfigured";
  state?: VerandaState;
  loginUrl?: string;
}

export function resolveApiUrl(path: string): string {
  if (
    path.startsWith("http://") ||
    path.startsWith("https://") ||
    path.startsWith("blob:") ||
    path.startsWith("./") ||
    path.startsWith("chrome-extension://") ||
    path.startsWith("moz-extension://") ||
    path.startsWith("data:")
  ) {
    return path;
  }
  if (isExtensionContext()) {
    const ext = loadExtensionConfig();
    if (!ext.serverUrl) return "";
    return ext.serverUrl + path;
  }
  return path;
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (isExtensionContext()) {
    const ext = loadExtensionConfig();
    if (ext.token) {
      headers["Authorization"] = `Bearer ${ext.token}`;
    }
  }
  return headers;
}

export async function fetchState(): Promise<StateFetchResult> {
  const url = resolveApiUrl("/api/state.json");
  if (!url) {
    return { status: "unconfigured" };
  }
  const headers = authHeaders();
  const etag = getCachedETag();
  if (etag) {
    headers["If-None-Match"] = etag;
  }

  try {
    const res = await fetch(url, {
      method: "GET",
      headers,
      credentials: isExtensionContext() ? "omit" : "same-origin",
    });
    if (res.status === 304) {
      return { status: "not_modified" };
    }
    if (res.status === 401) {
      let loginUrl = "/auth/login";
      try {
        const errBody = (await res.json()) as { loginUrl?: string };
        if (errBody.loginUrl) loginUrl = errBody.loginUrl;
      } catch {}
      return { status: "unauthorized", loginUrl };
    }
    if (!res.ok) {
      return { status: "offline" };
    }
    const newETag = res.headers.get("ETag");
    if (newETag) setCachedETag(newETag);
    const data = (await res.json()) as VerandaState;
    return { status: "ok", state: data };
  } catch {
    return { status: "offline" };
  }
}

export async function pushPrefs(prefs: Prefs): Promise<Prefs | null> {
  const url = resolveApiUrl("/api/prefs");
  if (!url) return null;
  try {
    const res = await fetch(url, {
      method: "PUT",
      headers: authHeaders({ "Content-Type": "application/json" }),
      credentials: isExtensionContext() ? "omit" : "same-origin",
      body: JSON.stringify(prefs),
    });
    if (!res.ok) return null;
    return (await res.json()) as Prefs;
  } catch {
    return null;
  }
}

export function recordVisitRemote(entry: HistoryEntry): void {
  const url = resolveApiUrl("/api/history");
  if (!url) return;
  const payload = JSON.stringify(entry);
  try {
    if (!isExtensionContext() && typeof navigator !== "undefined" && navigator.sendBeacon) {
      const blob = new Blob([payload], { type: "application/json" });
      if (navigator.sendBeacon(url, blob)) return;
    }
    void fetch(url, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      credentials: isExtensionContext() ? "omit" : "same-origin",
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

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
    credentials: isExtensionContext() ? "omit" : "same-origin",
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

export async function listNotes(): Promise<NoteItem[]> {
  const url = resolveApiUrl("/api/notes");
  if (!url) return [];
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: authHeaders(),
      credentials: isExtensionContext() ? "omit" : "same-origin",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { notes?: NoteItem[] };
    return data.notes || [];
  } catch {
    return [];
  }
}

export async function createNote(text: string): Promise<boolean> {
  const url = resolveApiUrl("/api/notes");
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      credentials: isExtensionContext() ? "omit" : "same-origin",
      body: JSON.stringify({ text }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function saveBookmarkUrl(targetUrl: string): Promise<boolean> {
  const url = resolveApiUrl("/api/actions/bookmarks/save");
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      credentials: isExtensionContext() ? "omit" : "same-origin",
      body: JSON.stringify({ url: targetUrl }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function searchBookmarks(query: string): Promise<BookmarkItem[]> {
  const url = resolveApiUrl(`/api/actions/bookmarks/search?q=${encodeURIComponent(query)}`);
  if (!url) return [];
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: authHeaders(),
      credentials: isExtensionContext() ? "omit" : "same-origin",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { bookmarks?: BookmarkItem[] };
    return data.bookmarks || [];
  } catch {
    return [];
  }
}

export async function triggerScene(entityId: string): Promise<boolean> {
  const url = resolveApiUrl("/api/actions/scene");
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      credentials: isExtensionContext() ? "omit" : "same-origin",
      body: JSON.stringify({ entityId }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function executeCustomCommand(id: string, query: string): Promise<{ ok: boolean; toast?: string }> {
  const url = resolveApiUrl("/api/actions/command");
  if (!url) return { ok: false };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      credentials: isExtensionContext() ? "omit" : "same-origin",
      body: JSON.stringify({ id, query }),
    });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as { toast?: string };
    return { ok: true, toast: data.toast };
  } catch {
    return { ok: false };
  }
}

export async function listTokens(): Promise<APITokenItem[]> {
  const url = resolveApiUrl("/api/tokens");
  if (!url) return [];
  try {
    const res = await fetch(url, {
      headers: authHeaders(),
      credentials: isExtensionContext() ? "omit" : "same-origin",
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { tokens?: APITokenItem[] };
    return data.tokens || [];
  } catch {
    return [];
  }
}

export async function createToken(name: string): Promise<{ token: APITokenItem; plaintext: string } | null> {
  const url = resolveApiUrl("/api/tokens");
  if (!url) return null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      credentials: isExtensionContext() ? "omit" : "same-origin",
      body: JSON.stringify({ name }),
    });
    if (!res.ok) return null;
    return (await res.json()) as { token: APITokenItem; plaintext: string };
  } catch {
    return null;
  }
}

export async function deleteToken(id: string): Promise<boolean> {
  const url = resolveApiUrl(`/api/tokens/${encodeURIComponent(id)}`);
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "DELETE",
      headers: authHeaders(),
      credentials: isExtensionContext() ? "omit" : "same-origin",
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function logout(): Promise<void> {
  const url = resolveApiUrl("/auth/logout");
  if (!url) return;
  try {
    await fetch(url, { method: "POST", credentials: "same-origin" });
  } catch {}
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
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    if (!isFallback) {
      protectedImgCache.set(full, objUrl);
    }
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
