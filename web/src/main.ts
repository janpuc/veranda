import "@fontsource/inter/latin-300.css";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-ext-400.css";
import "@fontsource/inter/latin-ext-500.css";
import "@fontsource/inter/latin-ext-600.css";
import "@fontsource/oswald/latin-400.css";
import "@fontsource/oswald/latin-500.css";
import "@fontsource/instrument-serif/latin-400.css";
import "./styles.css";

import {
  analyzeImageTone,
  createToken,
  deleteToken,
  executeCustomCommand,
  fetchState,
  listTokens,
  logout,
  pushPrefs,
  resolveApiUrl,
  resolveProtectedImageUrl,
  saveBookmarkUrl,
  searchBookmarks,
  streamAIAsk,
  triggerScene,
} from "./api";
import {
  buildBangURL,
  buildSearchURL,
  filterApps,
  filterScenes,
  parseBang,
  parseDirectURL,
  rankHistory,
} from "./commands";
import { BUNDLED_WALLPAPERS } from "./defaults";
import {
  hasBrowserHistoryPermission,
  loadLocalHistory,
  mergeHistory,
  recordVisit,
  requestBrowserHistoryPermission,
  saveLocalHistory,
  searchBrowserHistory,
} from "./history";
import {
  deleteLocalWallpaper,
  isExtensionContext,
  isPrefsDirty,
  listLocalWallpapers,
  loadCachedState,
  loadExtensionConfig,
  saveBootHint,
  saveCachedState,
  saveExtensionConfig,
  saveLocalPrefs,
  saveLocalWallpaper,
} from "./storage";
import type {
  AppItem,
  AppOverride,
  BangItem,
  ClockStyle,
  CommandMeta,
  DockPolicy,
  HistoryEntry,
  Mode,
  Prefs,
  SceneItem,
  SearchPolicy,
  Tone,
  ToneOverride,
  VerandaState,
  WallpaperItem,
} from "./types";

// --- State ---
let state: VerandaState = loadCachedState();
let historyEntries: HistoryEntry[] = mergeHistory(loadLocalHistory(), state.history || []);
let localWallpapers: WallpaperItem[] = [];
let activeSheet: "apps" | "notes" | "settings" | null = null;
let editingAppId: string | null = null;
let selectedSuggestionIndex = 0;
let mediaDismissedTitle = "";
let aiAbort: AbortController | null = null;
let prefsSyncTimer: number | null = null;
let asyncSearchTimer: number | null = null;
let toastTimer: number | null = null;
let loginUrl = "/auth/login";
let needsAuth = false;

type ActiveChip =
  | { kind: "bang"; bang: BangItem }
  | { kind: "command"; cmd: CommandMeta }
  | { kind: "save" }
  | { kind: "ai" }
  | { kind: "scene" }
  | null;
let activeChip: ActiveChip = null;

interface Suggestion {
  title: string;
  subtitle?: string;
  badge?: string;
  iconUrl?: string;
  glyph?: string;
  secondary?: boolean;
  run: () => void;
}
let currentSuggestions: Suggestion[] = [];

// --- DOM References ---
const elSceneBg = document.getElementById("scene-bg") as HTMLImageElement;
const elSceneFg = document.getElementById("scene-fg") as HTMLImageElement;
const elClockWrap = document.getElementById("clock-wrap") as HTMLElement;
const elClock = document.getElementById("clock") as HTMLTimeElement;
const elDate = document.getElementById("date-text") as HTMLElement;
const elWeatherSep = document.getElementById("weather-sep") as HTMLElement;
const elWeather = document.getElementById("weather-text") as HTMLElement;
const elAmbientPills = document.getElementById("ambient-pills") as HTMLElement;
const elModeChill = document.getElementById("mode-chill") as HTMLButtonElement;
const elModeWork = document.getElementById("mode-work") as HTMLButtonElement;
const elAuthBtn = document.getElementById("auth-btn") as HTMLButtonElement;
const elNotesBtn = document.getElementById("notes-btn") as HTMLButtonElement;
const elAppsBtn = document.getElementById("apps-btn") as HTMLButtonElement;
const elSettingsBtn = document.getElementById("settings-btn") as HTMLButtonElement;
const elMediaPill = document.getElementById("media-pill") as HTMLElement;
const elMediaText = document.getElementById("media-text") as HTMLElement;
const elMediaDismiss = document.getElementById("media-dismiss") as HTMLButtonElement;
const elCmdForm = document.getElementById("command-form") as HTMLFormElement;
const elCmdInput = document.getElementById("command-input") as HTMLInputElement;
const elCmdPrefix = document.getElementById("command-prefix") as HTMLElement;
const elActiveChip = document.getElementById("active-chip") as HTMLElement;
const elActiveChipIcon = document.getElementById("active-chip-icon") as HTMLImageElement;
const elActiveChipLabel = document.getElementById("active-chip-label") as HTMLElement;
const elActiveChipClear = document.getElementById("active-chip-clear") as HTMLButtonElement;
const elCmdHint = document.getElementById("command-hint") as HTMLElement;
const elCmdPanel = document.getElementById("command-panel") as HTMLElement;
const elLLMCard = document.getElementById("llm-card") as HTMLElement;
const elLLMTitle = document.getElementById("llm-card-title") as HTMLElement;
const elLLMBody = document.getElementById("llm-card-body") as HTMLElement;
const elLLMClose = document.getElementById("llm-card-close") as HTMLButtonElement;
const elDock = document.getElementById("dock") as HTMLElement;
const elSheetBackdrop = document.getElementById("sheet-backdrop") as HTMLElement;
const elSheet = document.getElementById("sheet") as HTMLElement;
const elSheetTitle = document.getElementById("sheet-title") as HTMLElement;
const elSheetBody = document.getElementById("sheet-body") as HTMLElement;
const elSheetClose = document.getElementById("sheet-close") as HTMLButtonElement;
const elToast = document.getElementById("toast") as HTMLElement;

// --- 0 ms Synchronous Initial Render ---
renderAll();
startClockTicker();
bindEvents();
handleInitialQueryParams();

// --- Background Hydration ---
void listLocalWallpapers().then((walls) => {
  localWallpapers = walls;
  if (state.prefs.wallpaperId.startsWith("local:")) {
    void renderWallpaper();
  }
});

void syncFromServer();

if ("serviceWorker" in navigator && !isExtensionContext()) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

// --- App Resolution (merges local overrides immediately) ---

function resolvedApps(): AppItem[] {
  const overrides = state.prefs.appOverrides || {};
  return (state.apps || [])
    .map((base) => {
      const ov = overrides[base.id];
      if (!ov) return base;
      return {
        ...base,
        name: ov.name || base.name,
        bang: ov.bang !== undefined && ov.bang !== "" ? ov.bang.replace(/^!/, "").toLowerCase() : base.bang,
        dock: ov.dock || base.dock,
        search: ov.search || base.search,
        weight: typeof ov.weight === "number" ? ov.weight : base.weight,
        modes: ov.modes && ov.modes.length > 0 ? ov.modes : base.modes,
      };
    })
    .sort((a, b) => {
      if (a.weight !== b.weight) return a.weight - b.weight;
      return a.name.localeCompare(b.name);
    });
}

function appsForMode(mode: Mode): AppItem[] {
  return resolvedApps().filter((a) => !a.modes || a.modes.length === 0 || a.modes.includes(mode));
}

function effectiveDockLimits(): { maxPinned: number; recentCount: number } {
  const maxPinned = state.prefs.dockMaxPinned > 0 ? state.prefs.dockMaxPinned : state.config.dockMaxPinned || 8;
  const recentCount = state.prefs.dockRecentCount >= 0 ? state.prefs.dockRecentCount : state.config.dockRecentCount ?? 3;
  return { maxPinned, recentCount };
}

function computeDock(): { pinned: AppItem[]; recent: AppItem[] } {
  const modeApps = appsForMode(state.prefs.mode);
  const { maxPinned, recentCount } = effectiveDockLimits();

  const included = modeApps.filter((a) => a.dock === "include");
  const autoApps = modeApps.filter((a) => a.dock === "auto");

  const pinned = (included.length > 0 ? included : autoApps).slice(0, maxPinned);
  const pinnedIds = new Set(pinned.map((a) => a.id));

  const recent: AppItem[] = [];
  if (recentCount > 0) {
    const byId = new Map(modeApps.map((a) => [a.id, a]));
    const byUrl = new Map(modeApps.map((a) => [a.url, a]));
    for (const h of historyEntries) {
      const app = (h.appId ? byId.get(h.appId) : undefined) || byUrl.get(h.url);
      if (!app || app.dock === "exclude" || pinnedIds.has(app.id)) continue;
      if (recent.some((r) => r.id === app.id)) continue;
      recent.push(app);
      if (recent.length >= recentCount) break;
    }
  }

  return { pinned, recent };
}

// --- Rendering ---

function renderAll(): void {
  renderClockAndDate();
  renderModeButtons();
  void renderWallpaper();
  renderWeatherAndAmbient();
  renderMediaPill();
  renderDock();
  renderAuthButton();
}

function allWallpapers(): WallpaperItem[] {
  const base = state.wallpapers && state.wallpapers.length > 0 ? state.wallpapers : BUNDLED_WALLPAPERS;
  return [...base, ...localWallpapers];
}

function activeWallpaper(): WallpaperItem {
  const list = allWallpapers();
  return list.find((w) => w.id === state.prefs.wallpaperId) || list[0] || BUNDLED_WALLPAPERS[0];
}

async function renderWallpaper(): Promise<void> {
  const wall = activeWallpaper();
  const isMobile = window.matchMedia("(max-width: 720px)").matches;
  const root = document.documentElement;

  root.style.setProperty("--scene-focal", isMobile ? wall.focalMobile : wall.focalDesktop);

  const effectiveTone: Tone =
    state.prefs.toneOverride === "dark" || state.prefs.toneOverride === "light"
      ? state.prefs.toneOverride
      : wall.tone;
  root.dataset.tone = effectiveTone;

  const baseTop = wall.clockTop ?? 15;
  const adjustedTop = Math.max(4, Math.min(34, baseTop + (state.prefs.clockOffset || 0)));
  root.style.setProperty("--clock-top", `${adjustedTop}vh`);
  root.style.setProperty("--clock-scale", String((state.prefs.clockScale || 100) / 100));
  root.dataset.clockDepth = String(state.prefs.clockDepth !== false);
  root.dataset.clockFade = String(state.prefs.clockFade !== false);

  const isNight = shouldApplyNightDim();
  root.dataset.night = isNight ? "true" : "false";

  const themeColor = isNight ? "#0b111b" : wall.themeColor;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", themeColor);
  saveBootHint(effectiveTone, themeColor, state.prefs.clockStyle || "oswald", state.prefs.clockDepth !== false, state.prefs.clockFade !== false);

  const bgSrc = wall.source === "immich" || wall.source === "folder" ? await resolveProtectedImageUrl(wall.bgUrl) : wall.bgUrl;
  if (bgSrc && elSceneBg.getAttribute("src") !== bgSrc) {
    elSceneBg.src = bgSrc;
  }

  if (wall.fgUrl && state.prefs.clockDepth !== false) {
    elSceneFg.classList.remove("hidden");
    if (elSceneFg.getAttribute("src") !== wall.fgUrl) {
      elSceneFg.src = wall.fgUrl;
    }
  } else {
    elSceneFg.classList.add("hidden");
    elSceneFg.removeAttribute("src");
  }
}

function shouldApplyNightDim(): boolean {
  if (!state.prefs.autoNightDim) return false;
  const hour = new Date().getHours();
  const start = state.config.nightStartHour ?? 22;
  const end = state.config.nightEndHour ?? 6;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

function renderClockAndDate(): void {
  const now = new Date();
  elClockWrap.classList.toggle("hidden", !state.prefs.clockVisible);
  document.documentElement.dataset.clockStyle = state.prefs.clockStyle || "oswald";

  let hours = now.getHours();
  if (!state.prefs.clock24h) {
    hours = hours % 12 || 12;
  }
  const hh = state.prefs.clock24h ? String(hours).padStart(2, "0") : String(hours);
  const mm = String(now.getMinutes()).padStart(2, "0");
  elClock.textContent = `${hh}:${mm}`;
  elClock.dateTime = now.toISOString();

  elDate.textContent = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(now);

  document.documentElement.dataset.night = shouldApplyNightDim() ? "true" : "false";
}

function startClockTicker(): void {
  const schedule = () => {
    const msToNextMin = 60000 - (Date.now() % 60000) + 50;
    window.setTimeout(() => {
      renderClockAndDate();
      schedule();
    }, msToNextMin);
  };
  schedule();
}

function renderModeButtons(): void {
  const mode = state.prefs.mode || "chill";
  elModeChill.setAttribute("aria-selected", mode === "chill" ? "true" : "false");
  elModeWork.setAttribute("aria-selected", mode === "work" ? "true" : "false");
}

function renderWeatherAndAmbient(): void {
  if (state.weather) {
    elWeatherSep.classList.remove("hidden");
    elWeather.classList.remove("hidden");
    const loc = state.weather.location ? ` · ${state.weather.location}` : "";
    elWeather.textContent = `${state.weather.tempC}°C ${state.weather.condition}${loc}`;
  } else {
    elWeatherSep.classList.add("hidden");
    elWeather.classList.add("hidden");
  }

  const pills = state.ambientPills || [];
  if (pills.length > 0) {
    elAmbientPills.innerHTML = "";
    for (const p of pills) {
      const chip = document.createElement("span");
      chip.className = p.tone === "warn" ? "ambient-chip warn" : "ambient-chip";
      chip.textContent = p.text;
      elAmbientPills.append(chip);
    }
    elAmbientPills.classList.remove("hidden");
  } else {
    elAmbientPills.classList.add("hidden");
  }
}

function renderMediaPill(): void {
  const media = state.media;
  if (!media || !media.playing || !media.title || media.title === mediaDismissedTitle) {
    elMediaPill.classList.add("hidden");
    return;
  }
  const parts = [media.title, media.subtitle, media.app].filter(Boolean);
  elMediaText.textContent = parts.join(" · ");
  elMediaPill.classList.remove("hidden");
}

function renderAuthButton(): void {
  elAuthBtn.classList.toggle("hidden", !(needsAuth && !isExtensionContext()));
}

function renderDock(): void {
  const { pinned, recent } = computeDock();
  elDock.innerHTML = "";

  const addDockItem = (app: AppItem, isRecent: boolean) => {
    const a = document.createElement("a");
    a.className = isRecent ? "dock-item recent" : "dock-item";
    a.href = app.url;
    a.title = app.bang ? `${app.name} (!${app.bang})` : app.name;
    a.addEventListener("click", () => {
      trackLaunch({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl });
    });

    const img = document.createElement("img");
    img.className = "dock-icon";
    img.alt = "";
    img.loading = "eager";
    applyIconSrc(img, app.iconUrl);

    const label = document.createElement("span");
    label.className = "dock-label";
    label.textContent = app.name;

    a.append(img, label);

    if (app.status === "degraded" || app.status === "down") {
      const dot = document.createElement("span");
      dot.className = `status-dot ${app.status}`;
      dot.title = app.status === "down" ? "Service down" : "Service degraded";
      a.append(dot);
    }
    elDock.append(a);
  };

  for (const app of pinned) addDockItem(app, false);
  if (pinned.length > 0 && recent.length > 0) {
    const sep = document.createElement("span");
    sep.className = "dock-sep";
    sep.setAttribute("aria-hidden", "true");
    elDock.append(sep);
  }
  for (const app of recent) addDockItem(app, true);
}

function trackLaunch(info: { url: string; appId?: string; title?: string; iconUrl?: string }): void {
  historyEntries = recordVisit(historyEntries, info);
  renderDock();
}

function openDestination(info: { url: string; appId?: string; title?: string; iconUrl?: string }): void {
  trackLaunch(info);
  window.location.href = info.url;
}

function applyIconSrc(img: HTMLImageElement, iconUrl: string): void {
  if (!iconUrl) return;
  if (!isExtensionContext()) {
    img.src = resolveApiUrl(iconUrl);
    return;
  }
  void resolveProtectedImageUrl(iconUrl).then((resolved) => {
    if (resolved) img.src = resolved;
  });
}

// --- Background Sync ---

async function syncFromServer(): Promise<void> {
  if (isPrefsDirty()) {
    const merged = await pushPrefs(state.prefs);
    if (merged) {
      state.prefs = merged;
      saveLocalPrefs(merged, false);
    }
  }

  const res = await fetchState();
  if (res.status === "unauthorized") {
    needsAuth = true;
    if (res.loginUrl) loginUrl = res.loginUrl;
    renderAuthButton();
    return;
  }
  if (res.status === "ok" && res.state) {
    needsAuth = false;
    const localUpdated = state.prefs.updatedAt || "";
    const remoteUpdated = res.state.prefs?.updatedAt || "";
    const keepLocalPrefs = isPrefsDirty() && localUpdated > remoteUpdated;

    state = {
      ...res.state,
      prefs: keepLocalPrefs ? state.prefs : res.state.prefs,
    };
    historyEntries = mergeHistory(historyEntries, state.history || []);
    saveLocalHistory(historyEntries);
    saveCachedState(state);
    renderAll();
    if (activeSheet === "apps") renderAppsSheet();
  }
}

function updatePrefs(patch: Partial<Prefs>): void {
  state.prefs = {
    ...state.prefs,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  saveCachedState(state);
  saveLocalPrefs(state.prefs, true);

  if (prefsSyncTimer !== null) window.clearTimeout(prefsSyncTimer);
  prefsSyncTimer = window.setTimeout(async () => {
    const saved = await pushPrefs(state.prefs);
    if (saved) {
      state.prefs = saved;
      saveLocalPrefs(saved, false);
    }
  }, 420);
}

// --- Inline Bang / Command Chip ---

function setActiveChip(chip: ActiveChip): void {
  activeChip = chip;
  if (!chip) {
    elActiveChip.classList.add("hidden");
    elActiveChipIcon.classList.add("hidden");
    elCmdPrefix.classList.remove("hidden");
    elCmdInput.placeholder = "Search, type a URL, or !bang";
    return;
  }

  elCmdPrefix.classList.add("hidden");
  elActiveChip.classList.remove("hidden");
  elActiveChipIcon.classList.add("hidden");

  switch (chip.kind) {
    case "bang":
      elActiveChipLabel.textContent = chip.bang.name;
      elCmdInput.placeholder = chip.bang.urlTemplate.includes("{query}") ? `Search ${chip.bang.name}` : `Press Enter to open ${chip.bang.name}`;
      if (chip.bang.iconUrl) {
        elActiveChipIcon.classList.remove("hidden");
        applyIconSrc(elActiveChipIcon, chip.bang.iconUrl);
      }
      break;
    case "command":
      elActiveChipLabel.textContent = chip.cmd.name;
      elCmdInput.placeholder = chip.cmd.placeholder || `Run ${chip.cmd.name}`;
      break;
    case "save":
      elActiveChipLabel.textContent = "Save Bookmark";
      elCmdInput.placeholder = "Paste URL to save";
      break;
    case "ai":
      elActiveChipLabel.textContent = "Ask AI";
      elCmdInput.placeholder = "Ask a quick question";
      break;
    case "scene":
      elActiveChipLabel.textContent = "Scene";
      elCmdInput.placeholder = "Filter Home Assistant scenes";
      break;
  }
}

function maybePromotePrefixToChip(): boolean {
  if (activeChip) return false;
  const raw = elCmdInput.value;

  if (raw === "? ") {
    elCmdInput.value = "";
    setActiveChip({ kind: "ai" });
    return true;
  }
  if (raw === "> " && state.config.actionsEnabled) {
    elCmdInput.value = "";
    setActiveChip({ kind: "scene" });
    return true;
  }
  if (raw.toLowerCase() === "!save " && state.config.bookmarksEnabled) {
    elCmdInput.value = "";
    setActiveChip({ kind: "save" });
    return true;
  }

  // Check declarative custom commands
  if (raw.endsWith(" ")) {
    const token = raw.trim().toLowerCase();
    const cmd = (state.commands || []).find((c) => c.trigger.toLowerCase() === token);
    if (cmd) {
      elCmdInput.value = "";
      setActiveChip({ kind: "command", cmd });
      return true;
    }
    // Check bangs (e.g. "!g " or "!gmap " or "!k ")
    if (token.startsWith("!") && token.length > 1) {
      const trig = token.slice(1);
      const found = (state.bangs || []).find((b) => b.trigger.toLowerCase() === trig);
      if (found) {
        elCmdInput.value = "";
        setActiveChip({ kind: "bang", bang: found });
        return true;
      }
    }
  }
  return false;
}

// --- Unified Omnibox Suggestions ---

function updateCommandUI(): void {
  maybePromotePrefixToChip();
  const raw = elCmdInput.value;
  const trimmed = raw.trim();
  selectedSuggestionIndex = 0;

  if (activeChip) {
    handleChippedSuggestions(trimmed);
    return;
  }

  if (!trimmed) {
    elCmdHint.classList.add("hidden");
    elCmdPanel.classList.add("hidden");
    currentSuggestions = [];
    return;
  }

  // Visual bang directory when typing "!"
  if (trimmed.startsWith("!")) {
    const partial = trimmed.slice(1).toLowerCase();
    const items: Suggestion[] = [];
    if (state.config.bookmarksEnabled && "save".startsWith(partial)) {
      items.push({
        title: "Save Bookmark",
        subtitle: "Save a link to your bookmarks",
        badge: "!save",
        glyph: "+",
        run: () => {
          elCmdInput.value = "";
          setActiveChip({ kind: "save" });
          elCmdInput.focus();
          updateCommandUI();
        },
      });
    }
    for (const cmd of state.commands || []) {
      const t = cmd.trigger.replace(/^!/, "").toLowerCase();
      if (!partial || t.startsWith(partial) || cmd.name.toLowerCase().includes(partial)) {
        items.push({
          title: cmd.name,
          subtitle: "Custom command",
          badge: cmd.trigger,
          glyph: "⌘",
          run: () => {
            elCmdInput.value = "";
            setActiveChip({ kind: "command", cmd });
            elCmdInput.focus();
            updateCommandUI();
          },
        });
      }
    }
    for (const b of state.bangs || []) {
      if (!partial || b.trigger.startsWith(partial) || b.name.toLowerCase().includes(partial)) {
        items.push({
          title: b.name,
          subtitle: hostFromUrl(b.urlTemplate),
          badge: `!${b.trigger}`,
          iconUrl: b.iconUrl,
          glyph: b.iconUrl ? undefined : "!",
          run: () => {
            elCmdInput.value = "";
            setActiveChip({ kind: "bang", bang: b });
            elCmdInput.focus();
            updateCommandUI();
          },
        });
      }
      if (items.length >= 8) break;
    }
    elCmdHint.textContent = "Bang";
    elCmdHint.classList.remove("hidden");
    currentSuggestions = items;
    renderSuggestions();
    return;
  }

  if (trimmed.startsWith(">") && state.config.actionsEnabled) {
    const q = trimmed.slice(1).trim();
    elCmdHint.textContent = "Scene";
    elCmdHint.classList.remove("hidden");
    currentSuggestions = filterScenes(q, state.scenes || []).map((s) => ({
      title: s.name,
      subtitle: s.id,
      badge: "Run",
      glyph: ">",
      run: () => void runScene(s),
    }));
    renderSuggestions();
    return;
  }

  if (trimmed.startsWith("?")) {
    elCmdHint.textContent = state.config.aiEnabled ? "Enter to ask" : "AI off";
    elCmdHint.classList.remove("hidden");
    elCmdPanel.classList.add("hidden");
    currentSuggestions = [];
    return;
  }

  // --- Standard Omnibox Ranking (Direct URL / Apps / History -> Search -> Secondary AI) ---
  const direct = parseDirectURL(trimmed);
  const suggestions: Suggestion[] = [];
  const seenUrls = new Set<string>();

  if (direct) {
    elCmdHint.textContent = "Open URL";
    elCmdHint.classList.remove("hidden");
    seenUrls.add(direct.url);
    suggestions.push({
      title: direct.display,
      subtitle: direct.url,
      badge: "Open",
      glyph: "↗",
      run: () => openDestination({ url: direct.url, title: direct.display }),
    });
    if (state.config.bookmarksEnabled) {
      suggestions.push({
        title: "Save to bookmarks",
        subtitle: direct.display,
        badge: "!save",
        glyph: "+",
        run: () => void runBookmarkSave(direct.url),
      });
    }
  } else {
    elCmdHint.classList.add("hidden");
  }

  // Merge scored apps and frecency visited history
  const matchedApps = filterApps(trimmed, appsForMode(state.prefs.mode));
  const matchedHistory = rankHistory(trimmed, historyEntries);

  type RankedHit = { score: number; suggestion: Suggestion; url: string };
  const hits: RankedHit[] = [];

  for (const { app, score } of matchedApps) {
    hits.push({
      score: score + 10, // Slight preference for discovered apps on ties
      url: app.url,
      suggestion: {
        title: app.name,
        subtitle: app.description || app.group,
        badge: app.bang ? `!${app.bang}` : app.group,
        iconUrl: app.iconUrl,
        run: () => openDestination({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl }),
      },
    });
  }

  for (const { entry, score } of matchedHistory) {
    hits.push({
      score,
      url: entry.url,
      suggestion: {
        title: entry.title || entry.host,
        subtitle: entry.host || entry.url,
        badge: "Visited",
        iconUrl: entry.iconUrl,
        glyph: entry.iconUrl ? undefined : "↺",
        run: () => openDestination({ url: entry.url, appId: entry.appId, title: entry.title, iconUrl: entry.iconUrl }),
      },
    });
  }

  hits.sort((a, b) => b.score - a.score);
  for (const h of hits) {
    if (seenUrls.has(h.url)) continue;
    seenUrls.add(h.url);
    suggestions.push(h.suggestion);
    if (suggestions.length >= 6) break;
  }

  // Default search engine row (placed first when nothing matched, otherwise right after local hits)
  const searchRow: Suggestion = {
    title: `Search for "${trimmed}"`,
    subtitle: hostFromUrl(state.config.searchUrl),
    badge: "Search",
    glyph: "⌕",
    run: () => {
      window.location.href = buildSearchURL(state.config.searchUrl, trimmed);
    },
  };
  suggestions.push(searchRow);

  // Secondary AI footer (strictly last, never primary)
  const aiRow: Suggestion | null =
    state.config.aiEnabled && !direct
      ? {
          title: `Ask AI about "${trimmed}"`,
          subtitle: "Secondary assistant",
          badge: "⌘↵",
          glyph: "?",
          secondary: true,
          run: () => void runAIAsk(trimmed),
        }
      : null;

  if (aiRow) suggestions.push(aiRow);

  currentSuggestions = suggestions;
  renderSuggestions();

  // Async enrichment: browser history (extension opt-in) + bookmark plugin search
  if (trimmed.length >= 2) {
    if (asyncSearchTimer !== null) window.clearTimeout(asyncSearchTimer);
    asyncSearchTimer = window.setTimeout(async () => {
      if (elCmdInput.value.trim() !== trimmed || activeChip) return;

      const [extHist, bms] = await Promise.all([
        searchBrowserHistory(trimmed),
        state.config.bookmarksEnabled && trimmed.length >= 3 ? searchBookmarks(trimmed) : Promise.resolve([]),
      ]);
      if (elCmdInput.value.trim() !== trimmed || activeChip) return;

      const extras: Suggestion[] = [];
      for (const h of extHist) {
        if (seenUrls.has(h.url)) continue;
        seenUrls.add(h.url);
        extras.push({
          title: h.title,
          subtitle: h.host,
          badge: "History",
          glyph: "↺",
          run: () => openDestination({ url: h.url, title: h.title }),
        });
        if (extras.length >= 3) break;
      }
      for (const bm of bms) {
        if (seenUrls.has(bm.url)) continue;
        seenUrls.add(bm.url);
        extras.push({
          title: bm.title,
          subtitle: hostFromUrl(bm.url),
          badge: "Bookmark",
          glyph: "★",
          run: () => openDestination({ url: bm.url, title: bm.title }),
        });
        if (extras.length >= 5) break;
      }

      if (extras.length > 0) {
        const tailCount = aiRow ? 2 : 1;
        currentSuggestions = [
          ...suggestions.slice(0, suggestions.length - tailCount),
          ...extras,
          ...suggestions.slice(suggestions.length - tailCount),
        ];
        renderSuggestions();
      }
    }, 180);
  }
}

function handleChippedSuggestions(trimmed: string): void {
  if (!activeChip) return;
  elCmdHint.classList.add("hidden");

  if (activeChip.kind === "scene") {
    currentSuggestions = filterScenes(trimmed, state.scenes || []).map((s) => ({
      title: s.name,
      subtitle: s.id,
      badge: "Run",
      glyph: ">",
      run: () => void runScene(s),
    }));
    renderSuggestions();
    return;
  }

  if (activeChip.kind === "bang") {
    const bang = activeChip.bang;
    const targetUrl = buildBangURL(bang, trimmed);
    currentSuggestions = [
      {
        title: trimmed ? `${bang.name}: ${trimmed}` : `Open ${bang.name}`,
        subtitle: hostFromUrl(targetUrl),
        badge: "Enter",
        iconUrl: bang.iconUrl,
        glyph: bang.iconUrl ? undefined : "↗",
        run: () => openDestination({ url: targetUrl, title: trimmed ? `${bang.name}: ${trimmed}` : bang.name, iconUrl: bang.iconUrl }),
      },
    ];
    renderSuggestions();
    return;
  }

  elCmdPanel.classList.add("hidden");
  currentSuggestions = [];
}

function renderSuggestions(): void {
  if (currentSuggestions.length === 0) {
    elCmdPanel.classList.add("hidden");
    elCmdPanel.innerHTML = "";
    return;
  }
  elCmdPanel.classList.remove("hidden");
  elCmdPanel.innerHTML = "";
  currentSuggestions.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const classes = ["suggestion-row"];
    if (idx === selectedSuggestionIndex) classes.push("active");
    if (item.secondary) classes.push("secondary");
    btn.className = classes.join(" ");
    btn.setAttribute("role", "option");

    if (item.iconUrl) {
      const img = document.createElement("img");
      img.className = "suggestion-icon";
      img.alt = "";
      applyIconSrc(img, item.iconUrl);
      btn.append(img);
    } else if (item.glyph) {
      const g = document.createElement("span");
      g.className = "suggestion-glyph";
      g.textContent = item.glyph;
      btn.append(g);
    }

    const main = document.createElement("span");
    main.className = "suggestion-main";
    const t = document.createElement("span");
    t.className = "suggestion-title";
    t.textContent = item.title;
    main.append(t);
    if (item.subtitle) {
      const sub = document.createElement("span");
      sub.className = "suggestion-sub";
      sub.textContent = item.subtitle;
      main.append(sub);
    }
    btn.append(main);

    if (item.badge) {
      const badge = document.createElement("span");
      badge.className = "suggestion-badge";
      badge.textContent = item.badge;
      btn.append(badge);
    }

    btn.addEventListener("click", () => item.run());
    elCmdPanel.append(btn);
  });
}

async function handleCommandSubmit(e: Event): Promise<void> {
  e.preventDefault();
  const trimmed = elCmdInput.value.trim();

  if (activeChip) {
    if (activeChip.kind === "bang") {
      const targetUrl = buildBangURL(activeChip.bang, trimmed);
      openDestination({
        url: targetUrl,
        title: trimmed ? `${activeChip.bang.name}: ${trimmed}` : activeChip.bang.name,
        iconUrl: activeChip.bang.iconUrl,
      });
      return;
    }
    if (activeChip.kind === "ai") {
      if (trimmed) void runAIAsk(trimmed);
      return;
    }
    if (activeChip.kind === "save") {
      const d = parseDirectURL(trimmed);
      if (d) await runBookmarkSave(d.url);
      return;
    }
    if (activeChip.kind === "scene") {
      currentSuggestions[selectedSuggestionIndex]?.run();
      return;
    }
    if (activeChip.kind === "command") {
      await runCustomCommand(activeChip.cmd, trimmed);
      return;
    }
  }

  if (!trimmed) return;

  if (trimmed.startsWith("?")) {
    const q = trimmed.slice(1).trim();
    if (q) void runAIAsk(q);
    return;
  }

  if (trimmed.toLowerCase().startsWith("!save ")) {
    const d = parseDirectURL(trimmed.slice(6).trim());
    if (d) {
      await runBookmarkSave(d.url);
      return;
    }
  }

  const bang = parseBang(trimmed, state.bangs || []);
  if (bang) {
    openDestination({
      url: bang.targetUrl,
      title: bang.query ? `${bang.bang.name}: ${bang.query}` : bang.bang.name,
      iconUrl: bang.bang.iconUrl,
    });
    return;
  }

  if (currentSuggestions.length > 0) {
    const picked = currentSuggestions[selectedSuggestionIndex];
    if (picked) {
      picked.run();
      return;
    }
  }

  const direct = parseDirectURL(trimmed);
  if (direct) {
    openDestination({ url: direct.url, title: direct.display });
    return;
  }

  window.location.href = buildSearchURL(state.config.searchUrl, trimmed);
}

async function runAIAsk(query: string, forceRequest = false): Promise<void> {
  if (!forceRequest && !state.config.aiEnabled) {
    showToast("AI plugin is not configured");
    return;
  }
  if (aiAbort) aiAbort.abort();
  aiAbort = new AbortController();

  elCmdPanel.classList.add("hidden");
  elLLMCard.classList.remove("hidden");
  elLLMTitle.textContent = query;
  elLLMBody.textContent = "";

  try {
    let full = "";
    await streamAIAsk(
      query,
      (delta) => {
        full += delta;
        renderFormattedAnswer(elLLMBody, full);
      },
      aiAbort.signal
    );
    if (!full.trim()) {
      elLLMBody.textContent = "No answer returned.";
    }
  } catch (err) {
    if ((err as Error).name !== "AbortError") {
      elLLMBody.textContent = "Assistant is unavailable right now.";
    }
  }
}

function renderFormattedAnswer(container: HTMLElement, text: string): void {
  container.innerHTML = "";
  const parts = text.split(/(`[^`]+`)/g);
  for (const part of parts) {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      const code = document.createElement("code");
      code.textContent = part.slice(1, -1);
      container.append(code);
    } else {
      container.append(document.createTextNode(part));
    }
  }
}

async function runBookmarkSave(url: string): Promise<void> {
  const ok = await saveBookmarkUrl(url);
  if (ok) {
    elCmdInput.value = "";
    setActiveChip(null);
    updateCommandUI();
    showToast("Saved bookmark");
  } else {
    showToast("Could not save link");
  }
}

async function runScene(scene: SceneItem): Promise<void> {
  const ok = await triggerScene(scene.id);
  if (ok) {
    elCmdInput.value = "";
    setActiveChip(null);
    updateCommandUI();
    showToast(`Activated ${scene.name}`);
  } else {
    showToast("Could not run scene");
  }
}

async function runCustomCommand(cmd: CommandMeta, query: string): Promise<void> {
  const res = await executeCustomCommand(cmd.id, query);
  if (res.ok) {
    elCmdInput.value = "";
    setActiveChip(null);
    updateCommandUI();
    showToast(res.toast || cmd.toast || `${cmd.name} done`);
  } else {
    showToast(`Could not run ${cmd.name}`);
  }
}

// --- Sheets (All Apps + Inline Overrides, Scratchpad, Settings) ---

function openSheet(kind: "apps" | "notes" | "settings"): void {
  activeSheet = kind;
  elSheetBackdrop.classList.remove("hidden");
  elSheet.classList.remove("hidden");
  if (kind === "apps") renderAppsSheet();
  if (kind === "notes") renderNotesSheet();
  if (kind === "settings") void renderSettingsSheet();
}

function closeSheet(): void {
  activeSheet = null;
  editingAppId = null;
  elSheetBackdrop.classList.add("hidden");
  elSheet.classList.add("hidden");
  elSheetBody.innerHTML = "";
}

function renderAppsSheet(): void {
  elSheetTitle.textContent = `All apps (${state.prefs.mode === "work" ? "Work" : "Chill"})`;
  elSheetBody.innerHTML = "";

  const apps = appsForMode(state.prefs.mode);
  if (apps.length === 0) {
    const p = document.createElement("p");
    p.style.color = "var(--text-secondary)";
    p.textContent = "No services discovered yet. Configure Kubernetes, Docker, or static apps in veranda.yaml.";
    elSheetBody.append(p);
    return;
  }

  const groups = new Map<string, AppItem[]>();
  for (const app of apps) {
    const g = app.group || "Apps";
    const list = groups.get(g) || [];
    list.push(app);
    groups.set(g, list);
  }

  for (const [groupName, groupApps] of groups) {
    const section = document.createElement("section");
    section.className = "group-section";

    const h = document.createElement("h3");
    h.className = "group-heading";
    h.textContent = groupName;

    const grid = document.createElement("div");
    grid.className = "apps-grid";

    for (const app of groupApps) {
      const wrap = document.createElement("div");
      wrap.className = "app-card-wrap";

      const card = document.createElement("a");
      card.className = "app-card";
      card.href = app.url;
      card.addEventListener("click", () => {
        trackLaunch({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl });
      });

      const img = document.createElement("img");
      img.className = "dock-icon";
      img.alt = "";
      applyIconSrc(img, app.iconUrl);

      const info = document.createElement("div");
      info.className = "app-card-info";
      const name = document.createElement("span");
      name.className = "app-card-name";
      name.textContent = app.name;
      const meta = document.createElement("span");
      meta.className = "app-card-meta";
      const tags: string[] = [];
      if (app.bang) tags.push(`!${app.bang}`);
      if (app.dock === "include") tags.push("pinned");
      if (app.dock === "exclude") tags.push("hidden dock");
      if (app.search === "exclude") tags.push("hidden search");
      meta.textContent = tags.join(" · ") || app.description || "";
      info.append(name, meta);

      const pin = document.createElement("button");
      pin.type = "button";
      const isPinned = app.dock === "include";
      pin.className = isPinned ? "card-action-btn pinned" : "card-action-btn";
      pin.title = isPinned ? "Remove dock pin" : "Pin to dock";
      pin.textContent = isPinned ? "★" : "☆";
      pin.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        setAppOverride(app.id, { dock: isPinned ? "auto" : "include" });
        renderDock();
        renderAppsSheet();
      });

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "card-action-btn";
      editBtn.title = "Edit dock, search, and weight";
      editBtn.textContent = "⚙";
      editBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        editingAppId = editingAppId === app.id ? null : app.id;
        renderAppsSheet();
      });

      card.append(img, info, pin, editBtn);
      if (app.status === "degraded" || app.status === "down") {
        const dot = document.createElement("span");
        dot.className = `status-dot ${app.status}`;
        card.append(dot);
      }
      wrap.append(card);

      if (editingAppId === app.id) {
        wrap.append(renderAppOverrideEditor(app));
      }

      grid.append(wrap);
    }

    section.append(h, grid);
    elSheetBody.append(section);
  }
}

function renderAppOverrideEditor(app: AppItem): HTMLElement {
  const ed = document.createElement("div");
  ed.className = "app-editor";

  // Dock policy
  const dockRow = document.createElement("div");
  dockRow.className = "app-editor-row";
  const dockLbl = document.createElement("span");
  dockLbl.textContent = "Dock";
  const dockSel = document.createElement("select");
  dockSel.className = "mini-select";
  for (const [val, label] of [
    ["auto", "Auto"],
    ["include", "Pin"],
    ["exclude", "Exclude"],
  ] as Array<[DockPolicy, string]>) {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = label;
    o.selected = app.dock === val;
    dockSel.append(o);
  }
  dockSel.addEventListener("change", () => {
    setAppOverride(app.id, { dock: dockSel.value as DockPolicy });
    renderDock();
    renderAppsSheet();
  });
  dockRow.append(dockLbl, dockSel);

  // Search policy
  const searchRow = document.createElement("div");
  searchRow.className = "app-editor-row";
  const searchLbl = document.createElement("span");
  searchLbl.textContent = "Search";
  const searchSel = document.createElement("select");
  searchSel.className = "mini-select";
  for (const [val, label] of [
    ["include", "Include"],
    ["exclude", "Exclude"],
  ] as Array<[SearchPolicy, string]>) {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = label;
    o.selected = app.search === val;
    searchSel.append(o);
  }
  searchSel.addEventListener("change", () => {
    setAppOverride(app.id, { search: searchSel.value as SearchPolicy });
    renderAppsSheet();
  });
  searchRow.append(searchLbl, searchSel);

  // Weight
  const weightRow = document.createElement("div");
  weightRow.className = "app-editor-row";
  const weightLbl = document.createElement("span");
  weightLbl.textContent = "Weight";
  const weightIn = document.createElement("input");
  weightIn.type = "number";
  weightIn.className = "mini-input";
  weightIn.style.width = "76px";
  weightIn.value = String(app.weight);
  weightIn.addEventListener("change", () => {
    const w = Number.parseInt(weightIn.value, 10);
    if (!Number.isNaN(w)) {
      setAppOverride(app.id, { weight: w });
      renderDock();
      renderAppsSheet();
    }
  });
  weightRow.append(weightLbl, weightIn);

  // Reset overrides
  const resetRow = document.createElement("div");
  resetRow.className = "app-editor-row";
  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "btn";
  resetBtn.style.minHeight = "30px";
  resetBtn.style.padding = "4px 10px";
  resetBtn.textContent = "Reset override";
  resetBtn.addEventListener("click", () => {
    const next = { ...(state.prefs.appOverrides || {}) };
    delete next[app.id];
    updatePrefs({ appOverrides: next });
    renderDock();
    renderAppsSheet();
  });
  resetRow.append(resetBtn);

  ed.append(dockRow, searchRow, weightRow, resetRow);
  return ed;
}

function setAppOverride(appId: string, patch: Partial<AppOverride>): void {
  const prev = state.prefs.appOverrides?.[appId] || {};
  const next = {
    ...(state.prefs.appOverrides || {}),
    [appId]: { ...prev, ...patch },
  };
  updatePrefs({ appOverrides: next });
}

function renderNotesSheet(): void {
  elSheetTitle.textContent = "Scratchpad";
  elSheetBody.innerHTML = "";

  const textarea = document.createElement("textarea");
  textarea.className = "scratchpad";
  textarea.placeholder = "Quiet notes synced across devices";
  textarea.value = state.prefs.scratchpad || "";
  textarea.addEventListener("input", () => {
    updatePrefs({ scratchpad: textarea.value });
  });

  elSheetBody.append(textarea);
  window.setTimeout(() => textarea.focus(), 40);
}

async function renderSettingsSheet(): Promise<void> {
  elSheetTitle.textContent = "Settings";
  elSheetBody.innerHTML = "";

  // 0. Extension Sync & Browser History (top of Settings inside extension)
  if (isExtensionContext()) {
    const extCfg = loadExtensionConfig();
    const extBlock = document.createElement("div");
    extBlock.className = "settings-block";
    const extLabel = document.createElement("div");
    extLabel.className = "settings-label";
    extLabel.textContent = "Veranda server sync";

    const srvIn = document.createElement("input");
    srvIn.className = "text-input";
    srvIn.placeholder = "https://veranda.example.com";
    srvIn.value = extCfg.serverUrl;

    const tokIn = document.createElement("input");
    tokIn.className = "text-input";
    tokIn.type = "password";
    tokIn.placeholder = "Personal API token";
    tokIn.value = extCfg.token;

    const saveExtBtn = document.createElement("button");
    saveExtBtn.type = "button";
    saveExtBtn.className = "btn";
    saveExtBtn.textContent = "Save and sync";
    saveExtBtn.addEventListener("click", async () => {
      saveExtensionConfig({
        ...loadExtensionConfig(),
        serverUrl: srvIn.value,
        token: tokIn.value,
      });
      await syncFromServer();
      showToast("Sync configuration saved");
    });

    const row = document.createElement("div");
    row.className = "field-row";
    row.append(srvIn, tokIn, saveExtBtn);

    const hasPerm = await hasBrowserHistoryPermission();
    const histToggle = makeToggle("Autocomplete browser history and bookmarks", Boolean(extCfg.browserHistoryEnabled && hasPerm), async (v) => {
      if (v) {
        const granted = await requestBrowserHistoryPermission();
        if (!granted) {
          showToast("Browser history permission was not granted");
          void renderSettingsSheet();
          return;
        }
      }
      saveExtensionConfig({ ...loadExtensionConfig(), browserHistoryEnabled: v });
      showToast(v ? "Browser history autocomplete enabled" : "Browser history autocomplete disabled");
    });

    extBlock.append(extLabel, row, histToggle);
    elSheetBody.append(extBlock);
  }

  // 1. Wallpapers
  const wallBlock = document.createElement("div");
  wallBlock.className = "settings-block";
  const wallLabel = document.createElement("div");
  wallLabel.className = "settings-label";
  wallLabel.textContent = "Wallpaper";
  const wallGrid = document.createElement("div");
  wallGrid.className = "wall-grid";

  for (const wall of allWallpapers()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = wall.id === state.prefs.wallpaperId ? "wall-card selected" : "wall-card";
    const img = document.createElement("img");
    img.alt = wall.name;
    if (wall.source === "immich" || wall.source === "folder") {
      void resolveProtectedImageUrl(wall.bgUrl).then((src) => {
        if (src) img.src = src;
      });
    } else {
      img.src = wall.bgUrl;
    }
    const label = document.createElement("span");
    label.className = "wall-card-name";
    label.textContent = wall.name;
    btn.append(img, label);
    btn.addEventListener("click", () => {
      updatePrefs({ wallpaperId: wall.id });
      void renderWallpaper();
      void renderSettingsSheet();
    });
    wallGrid.append(btn);
  }

  const uploadRow = document.createElement("div");
  uploadRow.className = "field-row";
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.className = "hidden";
  const uploadBtn = document.createElement("button");
  uploadBtn.type = "button";
  uploadBtn.className = "btn";
  uploadBtn.textContent = "Upload custom wallpaper";
  uploadBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    const { tone, themeColor } = await analyzeImageTone(file);
    const id = `local:${Date.now()}`;
    await saveLocalWallpaper({
      id,
      name: file.name.replace(/\.[^.]+$/, "").slice(0, 24) || "Custom",
      blob: file,
      tone,
      themeColor,
      createdAt: Date.now(),
    });
    localWallpapers = await listLocalWallpapers();
    updatePrefs({ wallpaperId: id });
    void renderWallpaper();
    void renderSettingsSheet();
    showToast("Wallpaper saved locally");
  });
  uploadRow.append(uploadBtn, fileInput);

  if (state.prefs.wallpaperId.startsWith("local:")) {
    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn";
    delBtn.textContent = "Remove current custom";
    delBtn.addEventListener("click", async () => {
      await deleteLocalWallpaper(state.prefs.wallpaperId);
      localWallpapers = await listLocalWallpapers();
      updatePrefs({ wallpaperId: "alpine-dusk" });
      void renderWallpaper();
      void renderSettingsSheet();
    });
    uploadRow.append(delBtn);
  }

  wallBlock.append(wallLabel, wallGrid, uploadRow);
  elSheetBody.append(wallBlock);

  // 2. Clock & Depth Controls (Apple lock-screen style)
  const displayBlock = document.createElement("div");
  displayBlock.className = "settings-block";
  const displayLabel = document.createElement("div");
  displayLabel.className = "settings-label";
  displayLabel.textContent = "Clock and depth";

  displayBlock.append(
    displayLabel,
    makeSegmented<ClockStyle>(
      "Clock font",
      state.prefs.clockStyle || "oswald",
      [
        { id: "oswald", label: "Condensed" },
        { id: "editorial", label: "Editorial" },
        { id: "minimal", label: "Minimal" },
      ],
      (val) => {
        updatePrefs({ clockStyle: val });
        renderClockAndDate();
        void renderSettingsSheet();
      }
    ),
    makeSegmented<ToneOverride>(
      "Contrast tone",
      state.prefs.toneOverride || "auto",
      [
        { id: "auto", label: "Auto" },
        { id: "dark", label: "Dark" },
        { id: "light", label: "Light" },
      ],
      (val) => {
        updatePrefs({ toneOverride: val });
        void renderWallpaper();
        void renderSettingsSheet();
      }
    ),
    makeToggle("Depth effect (tuck behind landscape)", state.prefs.clockDepth !== false, (v) => {
      updatePrefs({ clockDepth: v });
      void renderWallpaper();
    }),
    makeToggle("Clock atmospheric fade", state.prefs.clockFade !== false, (v) => {
      updatePrefs({ clockFade: v });
      void renderWallpaper();
    }),
    makeSlider("Clock vertical position", state.prefs.clockOffset || 0, -10, 10, 1, (v) => `${v > 0 ? "+" : ""}${v}`, (v) => {
      updatePrefs({ clockOffset: v });
      void renderWallpaper();
    }),
    makeSlider("Clock size", state.prefs.clockScale || 100, 75, 125, 5, (v) => `${v}%`, (v) => {
      updatePrefs({ clockScale: v });
      void renderWallpaper();
    }),
    makeToggle("24-hour clock", state.prefs.clock24h, (v) => {
      updatePrefs({ clock24h: v });
      renderClockAndDate();
    }),
    makeToggle("Show clock", state.prefs.clockVisible, (v) => {
      updatePrefs({ clockVisible: v });
      renderClockAndDate();
    }),
    makeToggle("Automatic late-night dim", state.prefs.autoNightDim, (v) => {
      updatePrefs({ autoNightDim: v });
      void renderWallpaper();
    })
  );
  elSheetBody.append(displayBlock);

  // 3. Dock Rules
  const dockBlock = document.createElement("div");
  dockBlock.className = "settings-block";
  const dockLabel = document.createElement("div");
  dockLabel.className = "settings-label";
  dockLabel.textContent = "Dock";
  const { maxPinned, recentCount } = effectiveDockLimits();
  dockBlock.append(
    dockLabel,
    makeSlider("Max pinned apps", maxPinned, 4, 14, 1, (v) => String(v), (v) => {
      updatePrefs({ dockMaxPinned: v });
      renderDock();
    }),
    makeSlider("Recent apps not on dock", recentCount, 0, 6, 1, (v) => String(v), (v) => {
      updatePrefs({ dockRecentCount: v });
      renderDock();
    })
  );
  elSheetBody.append(dockBlock);

  // 4. Custom Bangs
  const bangBlock = document.createElement("div");
  bangBlock.className = "settings-block";
  const bangLabel = document.createElement("div");
  bangLabel.className = "settings-label";
  bangLabel.textContent = "Custom bangs";

  const trigIn = document.createElement("input");
  trigIn.className = "text-input";
  trigIn.placeholder = "Trigger (e.g. d)";
  const nameIn = document.createElement("input");
  nameIn.className = "text-input";
  nameIn.placeholder = "Name (e.g. Docs)";
  const urlIn = document.createElement("input");
  urlIn.className = "text-input";
  urlIn.placeholder = "https://example.com/?q={query}";
  const addBangBtn = document.createElement("button");
  addBangBtn.type = "button";
  addBangBtn.className = "btn";
  addBangBtn.textContent = "Add";
  addBangBtn.addEventListener("click", () => {
    const trigger = trigIn.value.trim().replace(/^!/, "").toLowerCase();
    const name = nameIn.value.trim() || trigger;
    const urlTemplate = urlIn.value.trim();
    if (!trigger || !urlTemplate) return;
    const next = [...(state.prefs.customBangs || []).filter((b) => b.trigger !== trigger), { trigger, name, urlTemplate }];
    updatePrefs({ customBangs: next });
    state.bangs = [...state.bangs.filter((b) => b.trigger !== trigger), { trigger, name, urlTemplate, source: "custom" }];
    void renderSettingsSheet();
  });

  const bangRow = document.createElement("div");
  bangRow.className = "field-row";
  bangRow.append(trigIn, nameIn, urlIn, addBangBtn);
  bangBlock.append(bangLabel, bangRow);

  for (const cb of state.prefs.customBangs || []) {
    const item = document.createElement("div");
    item.className = "list-item";
    const span = document.createElement("span");
    span.textContent = `!${cb.trigger}  ${cb.name}  ${cb.urlTemplate}`;
    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "btn";
    rm.textContent = "Remove";
    rm.addEventListener("click", () => {
      const next = (state.prefs.customBangs || []).filter((b) => b.trigger !== cb.trigger);
      updatePrefs({ customBangs: next });
      state.bangs = state.bangs.filter((b) => !(b.source === "custom" && b.trigger === cb.trigger));
      void renderSettingsSheet();
    });
    item.append(span, rm);
    bangBlock.append(item);
  }
  elSheetBody.append(bangBlock);

  // 5. Personal API Tokens (on web)
  if (!isExtensionContext()) {
    const tokBlock = document.createElement("div");
    tokBlock.className = "settings-block";
    const tokLabel = document.createElement("div");
    tokLabel.className = "settings-label";
    tokLabel.textContent = "Browser extension tokens";

    const nameInput = document.createElement("input");
    nameInput.className = "text-input";
    nameInput.placeholder = "Token name (e.g. Laptop)";
    const genBtn = document.createElement("button");
    genBtn.type = "button";
    genBtn.className = "btn";
    genBtn.textContent = "Create token";
    const newTokContainer = document.createElement("div");
    const listContainer = document.createElement("div");
    listContainer.className = "settings-block";

    const refreshTokenList = async () => {
      const tokens = await listTokens();
      listContainer.innerHTML = "";
      for (const t of tokens) {
        const row = document.createElement("div");
        row.className = "list-item";
        const info = document.createElement("span");
        info.textContent = `${t.name} (${t.prefix})`;
        const rev = document.createElement("button");
        rev.type = "button";
        rev.className = "btn";
        rev.textContent = "Revoke";
        rev.addEventListener("click", async () => {
          await deleteToken(t.id);
          await refreshTokenList();
        });
        row.append(info, rev);
        listContainer.append(row);
      }
    };

    genBtn.addEventListener("click", async () => {
      const res = await createToken(nameInput.value.trim() || "Browser Extension");
      if (!res) {
        showToast("Could not create token");
        return;
      }
      nameInput.value = "";
      newTokContainer.innerHTML = "";
      const box = document.createElement("div");
      box.className = "token-box";
      box.textContent = `Copy now (shown once): ${res.plaintext}`;
      newTokContainer.append(box);
      await refreshTokenList();
    });

    const row = document.createElement("div");
    row.className = "field-row";
    row.append(nameInput, genBtn);
    tokBlock.append(tokLabel, row, newTokContainer, listContainer);
    elSheetBody.append(tokBlock);
    void refreshTokenList();

    if (state.config.authMode === "oidc" && state.user.authenticated) {
      const outBtn = document.createElement("button");
      outBtn.type = "button";
      outBtn.className = "btn";
      outBtn.textContent = `Sign out (${state.user.name || state.user.email || "user"})`;
      outBtn.addEventListener("click", async () => {
        await logout();
        window.location.reload();
      });
      elSheetBody.append(outBtn);
    }
  }
}

function makeSegmented<T extends string>(
  label: string,
  current: T,
  options: Array<{ id: T; label: string }>,
  onChange: (val: T) => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "toggle-row";
  const text = document.createElement("span");
  text.textContent = label;
  const seg = document.createElement("div");
  seg.className = "segmented";
  for (const opt of options) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = current === opt.id ? "segmented-btn active" : "segmented-btn";
    b.textContent = opt.label;
    b.addEventListener("click", () => onChange(opt.id));
    seg.append(b);
  }
  row.append(text, seg);
  return row;
}

function makeSlider(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  fmt: (v: number) => string,
  onChange: (v: number) => void
): HTMLElement {
  const row = document.createElement("div");
  row.className = "toggle-row";
  const text = document.createElement("span");
  text.textContent = label;
  const wrap = document.createElement("div");
  wrap.className = "slider-wrap";
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const valEl = document.createElement("span");
  valEl.className = "slider-val";
  valEl.textContent = fmt(value);
  input.addEventListener("input", () => {
    const n = Number(input.value);
    valEl.textContent = fmt(n);
    onChange(n);
  });
  wrap.append(input, valEl);
  row.append(text, wrap);
  return row;
}

function makeToggle(label: string, checked: boolean, onChange: (v: boolean) => void): HTMLElement {
  const row = document.createElement("label");
  row.className = "toggle-row";
  const text = document.createElement("span");
  text.textContent = label;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  row.append(text, input);
  return row;
}

function hostFromUrl(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return raw;
  }
}

function showToast(msg: string): void {
  elToast.textContent = msg;
  elToast.classList.remove("hidden");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    elToast.classList.add("hidden");
  }, 2800);
}

// --- Events & Keyboard-First UX ---

function bindEvents(): void {
  elModeChill.addEventListener("click", () => switchMode("chill"));
  elModeWork.addEventListener("click", () => switchMode("work"));
  elAuthBtn.addEventListener("click", () => {
    window.location.href = loginUrl;
  });
  elNotesBtn.addEventListener("click", () => openSheet("notes"));
  elAppsBtn.addEventListener("click", () => openSheet("apps"));
  elSettingsBtn.addEventListener("click", () => openSheet("settings"));
  elSheetClose.addEventListener("click", closeSheet);
  elSheetBackdrop.addEventListener("click", closeSheet);
  elActiveChipClear.addEventListener("click", () => {
    setActiveChip(null);
    elCmdInput.focus();
    updateCommandUI();
  });
  elLLMClose.addEventListener("click", () => {
    if (aiAbort) aiAbort.abort();
    elLLMCard.classList.add("hidden");
  });
  elMediaDismiss.addEventListener("click", () => {
    if (state.media?.title) mediaDismissedTitle = state.media.title;
    elMediaPill.classList.add("hidden");
  });

  elCmdForm.addEventListener("submit", (e) => void handleCommandSubmit(e));
  elCmdInput.addEventListener("input", updateCommandUI);
  elCmdInput.addEventListener("keydown", (e) => {
    if (e.key === "Backspace" && elCmdInput.value === "" && activeChip) {
      e.preventDefault();
      setActiveChip(null);
      updateCommandUI();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && state.config.aiEnabled) {
      const q = elCmdInput.value.trim();
      if (q) {
        e.preventDefault();
        void runAIAsk(q);
      }
      return;
    }
    if (e.key === "ArrowDown" && currentSuggestions.length > 0) {
      e.preventDefault();
      selectedSuggestionIndex = (selectedSuggestionIndex + 1) % currentSuggestions.length;
      renderSuggestions();
    } else if (e.key === "ArrowUp" && currentSuggestions.length > 0) {
      e.preventDefault();
      selectedSuggestionIndex = (selectedSuggestionIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
      renderSuggestions();
    } else if (e.key === "Escape") {
      setActiveChip(null);
      elCmdInput.value = "";
      elCmdInput.blur();
      updateCommandUI();
      elLLMCard.classList.add("hidden");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (activeSheet) closeSheet();
      return;
    }
    if (activeSheet) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (e.key.length === 1) {
      elCmdInput.focus();
    }
  });

  window.addEventListener("online", () => void syncFromServer());
  window.addEventListener("resize", () => void renderWallpaper());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      renderClockAndDate();
      void syncFromServer();
    }
  });
}

function handleInitialQueryParams(): void {
  const params = new URLSearchParams(window.location.search);
  const ask = params.get("ask")?.trim();
  const saved = params.get("saved");
  const saveError = params.get("save_error");
  const notice = params.get("notice")?.trim();
  const openSettings = params.get("settings");

  if (!ask && !saved && !saveError && !notice && !openSettings) return;
  window.history.replaceState({}, "", window.location.pathname || "/");

  if (openSettings === "1") {
    openSheet("settings");
    return;
  }
  if (ask) {
    setActiveChip({ kind: "ai" });
    elCmdInput.value = ask;
    void runAIAsk(ask, true);
    return;
  }
  if (notice) {
    showToast(notice);
  } else if (saved === "1") {
    showToast("Saved bookmark");
  } else if (saveError === "1") {
    showToast("Could not complete action");
  }
}

function switchMode(mode: Mode): void {
  if (state.prefs.mode === mode) return;
  updatePrefs({ mode });
  renderModeButtons();
  renderDock();
}
