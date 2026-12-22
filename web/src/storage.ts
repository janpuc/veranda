import { defaultPrefs, defaultState } from "./defaults";
import type { ExtensionSyncConfig, Prefs, Tone, VerandaState, WallpaperItem } from "./types";

const STATE_KEY = "veranda.state.v3";
const PREFS_KEY = "veranda.prefs.v3";
const ETAG_KEY = "veranda.etag.v3";
const DIRTY_KEY = "veranda.prefs.dirty.v3";
const BOOT_KEY = "veranda.boot";
const EXT_KEY = "veranda.ext.v1";

const IDB_NAME = "veranda-local";
const IDB_VERSION = 1;
const IDB_WALLS = "wallpapers";

export interface LocalWallpaperRecord {
  id: string;
  name: string;
  blob: Blob;
  tone: Tone;
  themeColor: string;
  createdAt: number;
}

export function isExtensionContext(): boolean {
  return window.location.protocol === "chrome-extension:" || window.location.protocol === "moz-extension:";
}

export function loadCachedState(): VerandaState {
  const fallback = defaultState();
  try {
    const raw = localStorage.getItem(STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<VerandaState>;
      Object.assign(fallback, parsed);
    }
    const localPrefsRaw = localStorage.getItem(PREFS_KEY);
    if (localPrefsRaw) {
      const localPrefs = { ...defaultPrefs(), ...(JSON.parse(localPrefsRaw) as Partial<Prefs>) };
      if (!fallback.prefs || localPrefs.updatedAt >= fallback.prefs.updatedAt) {
        fallback.prefs = localPrefs;
      }
    } else {
      fallback.prefs = { ...defaultPrefs(), ...(fallback.prefs || {}) };
    }
  } catch {
    // Fall back cleanly to defaults
  }
  return fallback;
}

export function saveCachedState(state: VerandaState): void {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
    localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
  } catch {
    // Ignore quota errors
  }
}

export function saveLocalPrefs(prefs: Prefs, dirty: boolean): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    if (dirty) {
      localStorage.setItem(DIRTY_KEY, "1");
    } else {
      localStorage.removeItem(DIRTY_KEY);
    }
  } catch {
    // Ignore quota errors
  }
}

export function isPrefsDirty(): boolean {
  try {
    return localStorage.getItem(DIRTY_KEY) === "1";
  } catch {
    return false;
  }
}

export function getCachedETag(): string {
  try {
    return localStorage.getItem(ETAG_KEY) || "";
  } catch {
    return "";
  }
}

export function setCachedETag(etag: string): void {
  try {
    if (etag) localStorage.setItem(ETAG_KEY, etag);
  } catch {
    // Ignore
  }
}

export function saveBootHint(tone: Tone, themeColor: string, clockStyle: string, clockDepth: boolean, clockFade: boolean): void {
  try {
    localStorage.setItem(BOOT_KEY, JSON.stringify({ tone, themeColor, clockStyle, clockDepth, clockFade }));
  } catch {
    // Ignore
  }
}

export function loadExtensionConfig(): ExtensionSyncConfig {
  try {
    const raw = localStorage.getItem(EXT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ExtensionSyncConfig>;
      return {
        serverUrl: (parsed.serverUrl || "").replace(/\/+$/, ""),
        token: parsed.token || "",
        browserHistoryEnabled: Boolean(parsed.browserHistoryEnabled),
        defaultProfile: parsed.defaultProfile || "",
      };
    }
  } catch {
    // Ignore
  }
  return { serverUrl: "", token: "", browserHistoryEnabled: false, defaultProfile: "" };
}

export function saveExtensionConfig(cfg: ExtensionSyncConfig): void {
  try {
    localStorage.setItem(
      EXT_KEY,
      JSON.stringify({
        serverUrl: cfg.serverUrl.trim().replace(/\/+$/, ""),
        token: cfg.token.trim(),
        browserHistoryEnabled: Boolean(cfg.browserHistoryEnabled),
        defaultProfile: (cfg.defaultProfile || "").trim(),
      })
    );
  } catch {
    // Ignore
  }
}

function openIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_WALLS)) {
        db.createObjectStore(IDB_WALLS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveLocalWallpaper(rec: LocalWallpaperRecord): Promise<void> {
  const db = await openIDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_WALLS, "readwrite");
    tx.objectStore(IDB_WALLS).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteLocalWallpaper(id: string): Promise<void> {
  const db = await openIDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_WALLS, "readwrite");
    tx.objectStore(IDB_WALLS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLocalWallpapers(): Promise<WallpaperItem[]> {
  try {
    const db = await openIDB();
    const records = await new Promise<LocalWallpaperRecord[]>((resolve, reject) => {
      const tx = db.transaction(IDB_WALLS, "readonly");
      const req = tx.objectStore(IDB_WALLS).getAll();
      req.onsuccess = () => resolve((req.result as LocalWallpaperRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    return records
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((r) => ({
        id: r.id,
        name: r.name,
        source: "local",
        bgUrl: URL.createObjectURL(r.blob),
        focalDesktop: "50% 50%",
        focalMobile: "50% 50%",
        tone: r.tone,
        themeColor: r.themeColor,
      }));
  } catch {
    return [];
  }
}
