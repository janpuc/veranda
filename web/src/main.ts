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
  createNote,
  createToken,
  deleteToken,
  executeCustomCommand,
  fetchState,
  listNotes,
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
  extractLeadingBang,
  filterApps,
  filterScenes,
  findBangByTrigger,
  isSearchableBang,
  parseBang,
  parseDirectURL,
  rankHistory,
} from "./commands";
import { BUNDLED_WALLPAPERS, DEFAULT_PROFILES } from "./defaults";
import {
  canonicalUrl,
  faviconUrlFor,
  hasBrowserHistoryPermission,
  hostOfUrl,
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
  AISource,
  AppItem,
  AppOverride,
  BangItem,
  ClockStyle,
  CommandMeta,
  DockPolicy,
  HistoryEntry,
  Prefs,
  Profile,
  ProfileSchedule,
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
let sessionProfile: string | null = null;
let profileMenuOpen = false;
let activeSheet: "apps" | "notes" | "settings" | "weather" | null = null;
let settingsTab: "wallpaper" | "clock" | "dock" | "bangs" | "sync" = "wallpaper";
let appsEditMode = false;
let appsFilterQuery = "";
let editingAppId: string | null = null;
let commandPopover: "none" | "suggestions" | "ai" | "help" = "none";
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
  badgeSearchable?: boolean;
  iconUrl?: string;
  faviconForUrl?: string;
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
const elDateWeatherPill = document.getElementById("date-weather-pill") as HTMLButtonElement;
const elDate = document.getElementById("date-text") as HTMLElement;
const elWeatherSep = document.getElementById("weather-sep") as HTMLElement;
const elWeather = document.getElementById("weather-text") as HTMLElement;
const elAmbientPills = document.getElementById("ambient-pills") as HTMLElement;
const elProfileSwitcher = document.getElementById("profile-switcher") as HTMLElement;
const elAuthBtn = document.getElementById("auth-btn") as HTMLButtonElement;
const elNotesBtn = document.getElementById("notes-btn") as HTMLButtonElement;
const elAppsBtn = document.getElementById("apps-btn") as HTMLButtonElement;
const elSettingsBtn = document.getElementById("settings-btn") as HTMLButtonElement;
const elMediaPill = document.getElementById("media-pill") as HTMLElement;
const elMediaText = document.getElementById("media-text") as HTMLElement;
const elMediaDismiss = document.getElementById("media-dismiss") as HTMLButtonElement;
const elCmdZone = document.getElementById("command-zone") as HTMLElement;
const elCmdForm = document.getElementById("command-form") as HTMLFormElement;
const elCmdInput = document.getElementById("command-input") as HTMLInputElement;
const elCmdPrefix = document.getElementById("command-prefix") as HTMLElement;
const elActiveChip = document.getElementById("active-chip") as HTMLElement;
const elActiveChipIcon = document.getElementById("active-chip-icon") as HTMLImageElement;
const elActiveChipLabel = document.getElementById("active-chip-label") as HTMLElement;
const elActiveChipClear = document.getElementById("active-chip-clear") as HTMLButtonElement;
const elCmdHint = document.getElementById("command-hint") as HTMLElement;
const elHelpBtn = document.getElementById("help-btn") as HTMLButtonElement;
const elHelpPopover = document.getElementById("help-popover") as HTMLElement;
const elCmdPanel = document.getElementById("command-panel") as HTMLElement;
const elLLMCard = document.getElementById("llm-card") as HTMLElement;
const elLLMTitle = document.getElementById("llm-card-title") as HTMLElement;
const elLLMBody = document.getElementById("llm-card-body") as HTMLElement;
const elLLMSources = document.getElementById("llm-sources") as HTMLElement;
const elLLMClose = document.getElementById("llm-card-close") as HTMLButtonElement;
const elDock = document.getElementById("dock") as HTMLElement;
const elSheetBackdrop = document.getElementById("sheet-backdrop") as HTMLElement;
const elSheet = document.getElementById("sheet") as HTMLElement;
const elSheetTitle = document.getElementById("sheet-title") as HTMLElement;
const elSheetHeaderActions = document.getElementById("sheet-header-actions") as HTMLElement;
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

// --- Profiles & Time-Based Schedule Resolution ---

function availableProfiles(): Profile[] {
  return state.profiles && state.profiles.length > 0 ? state.profiles : DEFAULT_PROFILES;
}

function matchesSchedule(sched: ProfileSchedule | undefined, now: Date): boolean {
  if (!sched) return false;
  const dayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const today = dayNames[now.getDay()];
  if (sched.days && sched.days.length > 0) {
    const allowed = sched.days.map((d) => d.trim().toLowerCase().slice(0, 3));
    if (!allowed.includes(today)) return false;
  }
  if (!sched.start || !sched.end) return Boolean(sched.days && sched.days.length > 0);

  const parseHM = (s: string): number | null => {
    const parts = s.split(":");
    if (parts.length !== 2) return null;
    const h = Number.parseInt(parts[0], 10);
    const m = Number.parseInt(parts[1], 10);
    if (Number.isNaN(h) || Number.isNaN(m)) return null;
    return h * 60 + m;
  };
  const startMin = parseHM(sched.start);
  const endMin = parseHM(sched.end);
  if (startMin === null || endMin === null) return false;

  const curMin = now.getHours() * 60 + now.getMinutes();
  return startMin <= endMin ? curMin >= startMin && curMin < endMin : curMin >= startMin || curMin < endMin;
}

function activeProfile(): Profile {
  const list = availableProfiles();
  const find = (id?: string | null) => (id ? list.find((p) => p.id === id) : undefined);

  if (sessionProfile) {
    const hit = find(sessionProfile);
    if (hit) return hit;
  }

  if (isExtensionContext()) {
    const extDefault = loadExtensionConfig().defaultProfile;
    if (extDefault && extDefault !== "auto") {
      const hit = find(extDefault);
      if (hit) return hit;
    }
  }

  if (state.prefs.profile && state.prefs.profile !== "auto") {
    const hit = find(state.prefs.profile);
    if (hit) return hit;
  }

  const now = new Date();
  const scheduled = list.find((p) => matchesSchedule(p.schedule, now));
  if (scheduled) return scheduled;

  return list[0];
}

// --- App Resolution (merges per-profile rules + user overrides) ---

function appsForProfile(profileId: string): AppItem[] {
  const overrides = state.prefs.appOverrides || {};
  const out: AppItem[] = [];

  for (const base of state.apps || []) {
    const ov = overrides[base.id];
    const effectiveProfiles = ov?.profiles && ov.profiles.length > 0 ? ov.profiles : base.profiles;
    if (effectiveProfiles && effectiveProfiles.length > 0 && !effectiveProfiles.includes(profileId)) {
      continue;
    }

    const rule = base.profileRules?.[profileId];
    if (rule?.hidden) {
      continue;
    }

    const merged: AppItem = {
      ...base,
      name: ov?.name || base.name,
      category: ov?.category || base.category || "Apps",
      bang: ov?.bang !== undefined && ov.bang !== "" ? ov.bang.replace(/^!/, "").toLowerCase() : base.bang,
      dock: ov?.dock || rule?.dock || base.dock,
      search: ov?.search || rule?.search || base.search,
      weight:
        typeof ov?.weight === "number"
          ? ov.weight
          : typeof rule?.weight === "number"
            ? rule.weight
            : base.weight,
      profiles: effectiveProfiles,
    };
    out.push(merged);
  }

  out.sort((a, b) => {
    if (a.weight !== b.weight) return a.weight - b.weight;
    return a.name.localeCompare(b.name);
  });
  return out;
}

function effectiveDockLimits(): { maxPinned: number; recentCount: number } {
  const maxPinned = state.prefs.dockMaxPinned > 0 ? state.prefs.dockMaxPinned : state.config.dockMaxPinned || 8;
  const recentCount = state.prefs.dockRecentCount >= 0 ? state.prefs.dockRecentCount : state.config.dockRecentCount ?? 3;
  return { maxPinned, recentCount };
}

function computeDock(): { pinned: AppItem[]; recent: AppItem[] } {
  const profApps = appsForProfile(activeProfile().id);
  const { maxPinned, recentCount } = effectiveDockLimits();

  const included = profApps.filter((a) => a.dock === "include");
  const autoApps = profApps.filter((a) => a.dock === "auto");

  const pinned = (included.length > 0 ? included : autoApps).slice(0, maxPinned);
  const pinnedIds = new Set(pinned.map((a) => a.id));

  const recent: AppItem[] = [];
  if (recentCount > 0) {
    const byId = new Map(profApps.map((a) => [a.id, a]));
    const byCanon = new Map(profApps.map((a) => [canonicalUrl(a.url), a]));
    const byHost = new Map<string, AppItem>();
    for (const a of profApps) {
      const h = hostOfUrl(a.url);
      if (h && !byHost.has(h)) byHost.set(h, a);
    }

    for (const h of historyEntries) {
      const app =
        (h.appId ? byId.get(h.appId) : undefined) ||
        byCanon.get(canonicalUrl(h.url)) ||
        (h.host ? byHost.get(h.host.toLowerCase()) : undefined);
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
  renderProfileSwitcher();
  renderNotesButton();
  renderCommandPlaceholder();
  void renderWallpaper();
  renderWeatherAndAmbient();
  renderMediaPill();
  renderDock();
  renderAuthButton();
}

function renderNotesButton(): void {
  elNotesBtn.classList.toggle("hidden", !state.config.notesEnabled);
}

function renderCommandPlaceholder(): void {
  if (activeChip) return;
  const parts = ["Search", "URL", "!bang"];
  if (state.config.aiEnabled) parts.push("? ask");
  elCmdInput.placeholder = parts.join(", ");
}

function renderProfileSwitcher(): void {
  const list = availableProfiles();
  const current = activeProfile();
  elProfileSwitcher.innerHTML = "";

  if (list.length <= 1) {
    elProfileSwitcher.classList.add("hidden");
    return;
  }
  elProfileSwitcher.classList.remove("hidden");

  // 2 to 3 profiles: clean frosted segmented pill
  if (list.length <= 3) {
    const sw = document.createElement("div");
    sw.className = "mode-switch";
    sw.setAttribute("role", "tablist");
    sw.setAttribute("aria-label", "Profile");
    for (const prof of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mode-btn";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", prof.id === current.id ? "true" : "false");
      btn.textContent = prof.name;
      btn.addEventListener("click", () => selectProfile(prof.id));
      sw.append(btn);
    }
    elProfileSwitcher.append(sw);
    return;
  }

  // 4+ profiles: compact frosted trigger + dropdown menu
  const trig = document.createElement("button");
  trig.type = "button";
  trig.className = "profile-trigger";
  trig.setAttribute("aria-haspopup", "listbox");
  trig.setAttribute("aria-expanded", String(profileMenuOpen));
  trig.innerHTML = `<span></span><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 9 6 6 6-6"/></svg>`;
  (trig.firstElementChild as HTMLElement).textContent = current.name;
  trig.addEventListener("click", (e) => {
    e.stopPropagation();
    profileMenuOpen = !profileMenuOpen;
    renderProfileSwitcher();
  });
  elProfileSwitcher.append(trig);

  if (profileMenuOpen) {
    const menu = document.createElement("div");
    menu.className = "profile-menu";
    menu.setAttribute("role", "listbox");
    for (const prof of list) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = prof.id === current.id ? "profile-menu-item active" : "profile-menu-item";
      const nameSpan = document.createElement("span");
      nameSpan.textContent = prof.name;
      item.append(nameSpan);
      if (prof.id === current.id) {
        const check = document.createElement("span");
        check.textContent = "✓";
        item.append(check);
      }
      item.addEventListener("click", () => {
        profileMenuOpen = false;
        selectProfile(prof.id);
      });
      menu.append(item);
    }
    elProfileSwitcher.append(menu);
  }
}

function selectProfile(profileId: string): void {
  sessionProfile = profileId;
  if (!isExtensionContext() || !loadExtensionConfig().defaultProfile || loadExtensionConfig().defaultProfile === "auto") {
    updatePrefs({ profile: profileId });
  }
  renderProfileSwitcher();
  renderDock();
  if (activeSheet === "apps") renderAppsSheet();
}

function allWallpapers(): WallpaperItem[] {
  const base = state.wallpapers && state.wallpapers.length > 0 ? state.wallpapers : BUNDLED_WALLPAPERS;
  return [...base, ...localWallpapers];
}

function activeWallpaper(): WallpaperItem {
  const list = allWallpapers();
  return list.find((w) => w.id === state.prefs.wallpaperId) || list[0] || BUNDLED_WALLPAPERS[0];
}

function parseFocalPosition(focal: string): [number, number] {
  const parts = (focal || "50% 50%").trim().split(/\s+/);
  const parsePart = (p: string | undefined, fallback: number): number => {
    if (!p) return fallback;
    if (p === "left" || p === "top") return 0;
    if (p === "center") return 0.5;
    if (p === "right" || p === "bottom") return 1;
    const n = Number.parseFloat(p);
    return Number.isNaN(n) ? fallback : Math.max(0, Math.min(1, n / 100));
  };
  return [parsePart(parts[0], 0.5), parsePart(parts[1], 0.5)];
}

// Anchors the clock directly onto each scene's object-fit: cover skyline coordinate
function layoutClockToScene(): void {
  const wall = activeWallpaper();
  const root = document.documentElement;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isMobile = vw <= 720;

  const natW = elSceneBg.naturalWidth > 0 ? elSceneBg.naturalWidth : 1920;
  const natH = elSceneBg.naturalHeight > 0 ? elSceneBg.naturalHeight : 1080;
  const scale = Math.max(vw / natW, vh / natH);
  const renH = natH * scale;

  const focal = isMobile ? wall.focalMobile : wall.focalDesktop;
  const [, posY] = parseFocalPosition(focal);
  const imgTop = (vh - renH) * posY;

  const anchorY = wall.anchorY && wall.anchorY > 0 ? wall.anchorY : 0.46;
  const clockHeightRatio = wall.clockHeight && wall.clockHeight > 0 ? wall.clockHeight : 0.26;
  const userScale = (state.prefs.clockScale || 100) / 100;

  const style = state.prefs.clockStyle || "oswald";
  const widthClampFactor = style === "minimal" ? 0.25 : style === "editorial" ? 0.31 : 0.32;
  const rawFontPx = renH * clockHeightRatio * userScale;
  const maxFontPx = Math.min(vw * widthClampFactor * userScale, vh * 0.36 * userScale);
  const fontPx = Math.max(72, Math.min(rawFontPx, maxFontPx));

  // Digit bottom baseline sits cleanly behind the scene skyline peak
  const skylinePx = imgTop + anchorY * renH;
  const userOffsetPx = ((state.prefs.clockOffset || 0) / 100) * vh;
  const digitVisualHeight = fontPx * 0.82;
  const minTopPx = isMobile ? 96 : 112;
  const maxTopPx = Math.max(minTopPx, vh - digitVisualHeight - 210);
  const topPx = Math.max(minTopPx, Math.min(maxTopPx, skylinePx - digitVisualHeight + userOffsetPx));

  root.style.setProperty("--clock-size-px", `${Math.round(fontPx)}px`);
  root.style.setProperty("--clock-top-px", `${Math.round(topPx)}px`);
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

  root.dataset.clockDepth = String(state.prefs.clockDepth !== false);
  root.dataset.clockFade = String(state.prefs.clockFade !== false);
  layoutClockToScene();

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
  layoutClockToScene();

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
      renderProfileSwitcher();
      schedule();
    }, msToNextMin);
  };
  schedule();
}

function renderWeatherAndAmbient(): void {
  if (state.weather) {
    elWeatherSep.classList.remove("hidden");
    elWeather.classList.remove("hidden");
    elDateWeatherPill.classList.add("has-weather");
    elDateWeatherPill.title = "Open forecast";
    const loc = state.weather.location ? ` · ${state.weather.location}` : "";
    elWeather.textContent = `${state.weather.tempC}°C ${state.weather.condition}${loc}`;
  } else {
    elWeatherSep.classList.add("hidden");
    elWeather.classList.add("hidden");
    elDateWeatherPill.classList.remove("has-weather");
    elDateWeatherPill.removeAttribute("title");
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

// Inline monogram fallback guarantees no broken image icon can ever render
function monogramDataUrl(label: string): string {
  const ch = (label.trim().charAt(0) || "V").toUpperCase().replace(/[^A-Z0-9]/g, "V");
  let hash = 0;
  for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="hsl(${hue} 24% 26%)"/><text x="32" y="42" text-anchor="middle" font-family="Inter,system-ui,sans-serif" font-size="30" font-weight="600" fill="rgba(248,250,252,0.92)">${ch}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function applyIconSrc(img: HTMLImageElement, iconUrl: string, fallbackLabel: string): void {
  const fallback = monogramDataUrl(fallbackLabel);
  img.onerror = () => {
    img.onerror = null;
    img.src = fallback;
  };
  if (!iconUrl) {
    img.src = fallback;
    return;
  }
  if (!isExtensionContext() || !iconUrl.startsWith("/api/")) {
    img.src = resolveApiUrl(iconUrl);
    return;
  }
  void resolveProtectedImageUrl(iconUrl).then((resolved) => {
    img.src = resolved || fallback;
  });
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
    applyIconSrc(img, app.iconUrl, app.name);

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
  // Automatically associate appId if launching by URL or bang
  let appId = info.appId;
  if (!appId) {
    const profApps = appsForProfile(activeProfile().id);
    const canon = canonicalUrl(info.url);
    const host = hostOfUrl(info.url);
    const hit = profApps.find((a) => canonicalUrl(a.url) === canon || (host && hostOfUrl(a.url) === host));
    if (hit) appId = hit.id;
  }
  historyEntries = recordVisit(historyEntries, { ...info, appId });
  renderDock();
}

function openDestination(info: { url: string; appId?: string; title?: string; iconUrl?: string }): void {
  trackLaunch(info);
  window.location.href = info.url;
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
    if (activeSheet === "weather") renderWeatherSheet();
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

// --- Mutually Exclusive Command Popovers ---

function setCommandPopover(next: "none" | "suggestions" | "ai" | "help"): void {
  if (commandPopover === "ai" && next !== "ai" && aiAbort) {
    aiAbort.abort();
    aiAbort = null;
  }
  commandPopover = next;
  elCmdPanel.classList.toggle("hidden", next !== "suggestions");
  elLLMCard.classList.toggle("hidden", next !== "ai");
  elHelpPopover.classList.toggle("hidden", next !== "help");
  elHelpBtn.classList.toggle("active", next === "help");
  if (next === "help") {
    renderHelpPopover();
  }
}

function renderHelpPopover(): void {
  const rows: Array<[string, string]> = [
    ["!g, !y, !gh", "Search directly with bangs"],
    ["site.com", "Open any URL directly"],
    ["!app", "Jump to a discovered app"],
  ];
  if (state.config.aiEnabled) {
    rows.push(["? question", "Ask AI with web and app context"]);
    rows.push(["Cmd+Enter", "Ask AI for current query"]);
  }
  if (state.config.bookmarksEnabled) {
    rows.push(["!save url", "Save a link to bookmarks"]);
  }
  if (state.config.actionsEnabled) {
    rows.push(["> scene", "Trigger a Home Assistant scene"]);
  }
  for (const cmd of (state.commands || []).slice(0, 3)) {
    rows.push([cmd.trigger, cmd.name]);
  }
  rows.push(["Esc", "Dismiss popovers and clear"]);

  elHelpPopover.innerHTML = "";
  const title = document.createElement("h3");
  title.className = "help-title";
  title.textContent = "Command bar shortcuts";
  const grid = document.createElement("div");
  grid.className = "help-grid";
  for (const [k, desc] of rows) {
    const row = document.createElement("div");
    row.className = "help-row";
    const key = document.createElement("span");
    key.className = "help-key";
    key.textContent = k;
    const text = document.createElement("span");
    text.textContent = desc;
    row.append(key, text);
    grid.append(row);
  }
  elHelpPopover.append(title, grid);
}

// --- Inline Bang / Command Chip ---

function setActiveChip(chip: ActiveChip): void {
  activeChip = chip;
  if (!chip) {
    elActiveChip.classList.add("hidden");
    elActiveChipIcon.classList.add("hidden");
    elCmdPrefix.classList.remove("hidden");
    renderCommandPlaceholder();
    return;
  }

  elCmdPrefix.classList.add("hidden");
  elActiveChip.classList.remove("hidden");
  elActiveChipIcon.classList.add("hidden");

  switch (chip.kind) {
    case "bang": {
      elActiveChipLabel.textContent = `Search ${chip.bang.name}`;
      elCmdInput.placeholder = `Query for ${chip.bang.name}`;
      const iconSrc =
        chip.bang.iconUrl || faviconUrlFor((chip.bang.openUrl || chip.bang.urlTemplate).replace("{query}", ""), state.apps || []);
      if (iconSrc) {
        elActiveChipIcon.classList.remove("hidden");
        applyIconSrc(elActiveChipIcon, iconSrc, chip.bang.name);
      }
      break;
    }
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

  const aiMatch = raw.match(/^\?\s+(.*)$/);
  if (aiMatch) {
    elCmdInput.value = aiMatch[1];
    setActiveChip({ kind: "ai" });
    return true;
  }

  const sceneMatch = state.config.actionsEnabled ? raw.match(/^>\s+(.*)$/) : null;
  if (sceneMatch) {
    elCmdInput.value = sceneMatch[1];
    setActiveChip({ kind: "scene" });
    return true;
  }

  const saveMatch = state.config.bookmarksEnabled ? raw.match(/^!save\s+(.*)$/i) : null;
  if (saveMatch) {
    elCmdInput.value = saveMatch[1];
    setActiveChip({ kind: "save" });
    return true;
  }

  const cmdMatch = raw.match(/^([!>][a-z0-9_-]+)\s+(.*)$/i);
  if (cmdMatch) {
    const token = cmdMatch[1].toLowerCase();
    const cmd = (state.commands || []).find((c) => c.trigger.toLowerCase() === token);
    if (cmd) {
      elCmdInput.value = cmdMatch[2];
      setActiveChip({ kind: "command", cmd });
      return true;
    }
  }

  // Matches "!y test", "!y ", "!gmap coffee", "!k " even on paste or fast typing
  const leadBang = extractLeadingBang(raw, state.bangs || []);
  if (leadBang) {
    elCmdInput.value = leadBang.rest;
    setActiveChip({ kind: "bang", bang: leadBang.bang });
    return true;
  }

  return false;
}

// --- Unified Omnibox Suggestions ---

function updateCommandUI(): void {
  // Typing or editing dismisses stale AI answers and help popover cleanly
  if (commandPopover === "ai" || commandPopover === "help") {
    setCommandPopover("none");
  }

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
    currentSuggestions = [];
    setCommandPopover("none");
    return;
  }

  // Visual bang directory when typing "!"
  if (trimmed.startsWith("!")) {
    const spaceIdx = trimmed.search(/\s/);
    const hasSpace = spaceIdx !== -1;
    const partial = (hasSpace ? trimmed.slice(1, spaceIdx) : trimmed.slice(1)).toLowerCase();
    const afterText = hasSpace ? trimmed.slice(spaceIdx + 1).trim() : "";

    const items: Suggestion[] = [];
    if (state.config.bookmarksEnabled && (!partial || "save".startsWith(partial))) {
      items.push({
        title: "Save Bookmark",
        subtitle: "Save a link to your bookmarks",
        badge: "!save",
        glyph: "+",
        run: () => {
          elCmdInput.value = afterText;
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
            elCmdInput.value = afterText;
            setActiveChip({ kind: "command", cmd });
            elCmdInput.focus();
            updateCommandUI();
          },
        });
      }
    }
    for (const b of state.bangs || []) {
      const aliasHit = (b.aliases || []).some((al) => al.toLowerCase().startsWith(partial));
      if (!partial || b.trigger.startsWith(partial) || aliasHit || b.name.toLowerCase().includes(partial)) {
        const searchable = isSearchableBang(b);
        // When user already typed a trailing query ("!foo bar"), only offer searchable bangs
        if (hasSpace && !searchable) continue;
        const targetSample = b.openUrl || b.urlTemplate.replace("{query}", "");
        const host = hostOfUrl(targetSample);
        items.push({
          title: searchable ? b.name : `Open ${b.name}`,
          subtitle: searchable ? `Search on ${host || b.urlTemplate}` : host || b.urlTemplate,
          badge: searchable ? `!${b.trigger} · Search` : `!${b.trigger} · Open`,
          badgeSearchable: searchable,
          iconUrl: b.iconUrl,
          faviconForUrl: b.iconUrl ? undefined : targetSample,
          run: () => {
            if (!searchable) {
              openDestination({
                url: buildBangURL(b, ""),
                appId: b.appId,
                title: b.name,
                iconUrl: b.iconUrl,
              });
              return;
            }
            elCmdInput.value = afterText;
            setActiveChip({ kind: "bang", bang: b });
            elCmdInput.focus();
            updateCommandUI();
          },
        });
      }
      if (items.length >= 8) break;
    }

    if (hasSpace && items.length === 0) {
      const exactOpen = findBangByTrigger(partial, state.bangs || []);
      if (exactOpen && !isSearchableBang(exactOpen)) {
        elCmdHint.textContent = "Open-only app";
        items.push({
          title: `Open ${exactOpen.name}`,
          subtitle: `${exactOpen.name} does not support inline search`,
          badge: "Open",
          iconUrl: exactOpen.iconUrl,
          run: () =>
            openDestination({
              url: buildBangURL(exactOpen, ""),
              appId: exactOpen.appId,
              title: exactOpen.name,
              iconUrl: exactOpen.iconUrl,
            }),
        });
      } else {
        elCmdHint.textContent = "Unknown bang";
      }
      items.push({
        title: `Search for "${trimmed}"`,
        subtitle: hostOfUrl(state.config.searchUrl),
        badge: "Search",
        glyph: "⌕",
        run: () => {
          window.location.href = buildSearchURL(state.config.searchUrl, trimmed);
        },
      });
    } else {
      elCmdHint.textContent = "Bang";
    }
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
    currentSuggestions = [];
    setCommandPopover("none");
    return;
  }

  // --- Standard Omnibox Ranking (Direct URL / Apps / History -> Search -> Secondary AI) ---
  const direct = parseDirectURL(trimmed);
  const suggestions: Suggestion[] = [];
  const seenUrls = new Set<string>();
  const profApps = appsForProfile(activeProfile().id);

  if (direct) {
    elCmdHint.textContent = "Open URL";
    elCmdHint.classList.remove("hidden");
    seenUrls.add(canonicalUrl(direct.url));
    suggestions.push({
      title: direct.display,
      subtitle: direct.url,
      badge: "Open",
      faviconForUrl: direct.url,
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

  const matchedApps = filterApps(trimmed, profApps);
  const matchedHistory = rankHistory(trimmed, historyEntries);

  type RankedHit = { score: number; suggestion: Suggestion; canon: string };
  const hits: RankedHit[] = [];

  for (const { app, score } of matchedApps) {
    hits.push({
      score: score + 10,
      canon: canonicalUrl(app.url),
      suggestion: {
        title: app.name,
        subtitle: app.description || app.category,
        badge: app.bang ? `!${app.bang}` : app.category,
        iconUrl: app.iconUrl,
        run: () => openDestination({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl }),
      },
    });
  }

  for (const { entry, score } of matchedHistory) {
    hits.push({
      score,
      canon: canonicalUrl(entry.url),
      suggestion: {
        title: entry.title || entry.host,
        subtitle: entry.host || entry.url,
        badge: "Visited",
        iconUrl: entry.iconUrl,
        faviconForUrl: entry.iconUrl ? undefined : entry.url,
        run: () => openDestination({ url: entry.url, appId: entry.appId, title: entry.title, iconUrl: entry.iconUrl }),
      },
    });
  }

  hits.sort((a, b) => b.score - a.score);
  for (const h of hits) {
    if (seenUrls.has(h.canon)) continue;
    seenUrls.add(h.canon);
    suggestions.push(h.suggestion);
    if (suggestions.length >= 6) break;
  }

  const searchRow: Suggestion = {
    title: `Search for "${trimmed}"`,
    subtitle: hostOfUrl(state.config.searchUrl),
    badge: "Search",
    glyph: "⌕",
    run: () => {
      window.location.href = buildSearchURL(state.config.searchUrl, trimmed);
    },
  };
  suggestions.push(searchRow);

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

  // Async enrichment: browser history (filtered, with favicons) + bookmark plugin search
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
        const canon = canonicalUrl(h.url);
        if (seenUrls.has(canon)) continue;
        seenUrls.add(canon);
        extras.push({
          title: h.title,
          subtitle: h.host,
          badge: "History",
          faviconForUrl: h.url,
          run: () => openDestination({ url: h.url, title: h.title }),
        });
        if (extras.length >= 3) break;
      }
      for (const bm of bms) {
        const canon = canonicalUrl(bm.url);
        if (seenUrls.has(canon)) continue;
        seenUrls.add(canon);
        extras.push({
          title: bm.title,
          subtitle: hostOfUrl(bm.url),
          badge: "Bookmark",
          faviconForUrl: bm.url,
          run: () => openDestination({ url: bm.url, title: bm.title }),
        });
        if (extras.length >= 5) break;
      }

      if (extras.length > 0 && commandPopover === "suggestions") {
        const tailCount = aiRow ? 2 : 1;
        currentSuggestions = [
          ...suggestions.slice(0, suggestions.length - tailCount),
          ...extras,
          ...suggestions.slice(suggestions.length - tailCount),
        ];
        renderSuggestions();
      }
    }, 150);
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
        title: trimmed ? `Search ${bang.name} for "${trimmed}"` : `Open ${bang.name}`,
        subtitle: hostOfUrl(targetUrl),
        badge: trimmed ? "Search" : "Open",
        badgeSearchable: Boolean(trimmed),
        iconUrl: bang.iconUrl,
        faviconForUrl: bang.iconUrl ? undefined : targetUrl,
        run: () =>
          openDestination({
            url: targetUrl,
            appId: bang.appId,
            title: trimmed ? `${bang.name}: ${trimmed}` : bang.name,
            iconUrl: bang.iconUrl,
          }),
      },
    ];
    renderSuggestions();
    return;
  }

  currentSuggestions = [];
  setCommandPopover("none");
}

function renderSuggestions(): void {
  if (currentSuggestions.length === 0) {
    elCmdPanel.innerHTML = "";
    if (commandPopover === "suggestions") setCommandPopover("none");
    return;
  }
  setCommandPopover("suggestions");
  elCmdPanel.innerHTML = "";
  const allApps = state.apps || [];

  currentSuggestions.forEach((item, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const classes = ["suggestion-row"];
    if (idx === selectedSuggestionIndex) classes.push("active");
    if (item.secondary) classes.push("secondary");
    btn.className = classes.join(" ");
    btn.setAttribute("role", "option");

    const resolvedIcon = item.iconUrl || (item.faviconForUrl ? faviconUrlFor(item.faviconForUrl, allApps) : "");
    if (resolvedIcon) {
      const img = document.createElement("img");
      img.className = "suggestion-icon";
      img.alt = "";
      applyIconSrc(img, resolvedIcon, item.title);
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
      badge.className = item.badgeSearchable ? "suggestion-badge searchable" : "suggestion-badge";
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
        appId: activeChip.bang.appId,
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
      appId: bang.bang.appId,
      title: bang.query ? `${bang.bang.name}: ${bang.query}` : bang.bang.name,
      iconUrl: bang.bang.iconUrl,
    });
    return;
  }

  if (currentSuggestions.length > 0 && commandPopover === "suggestions") {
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

  setCommandPopover("ai");
  elLLMTitle.textContent = query;
  elLLMBody.textContent = "Thinking";
  elLLMSources.innerHTML = "";
  elLLMSources.classList.add("hidden");

  try {
    let full = "";
    await streamAIAsk(
      query,
      (delta) => {
        full += delta;
        renderFormattedAnswer(elLLMBody, full);
      },
      (sources: AISource[]) => {
        renderAISources(sources);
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

function renderAISources(sources: AISource[]): void {
  if (!sources || sources.length === 0) {
    elLLMSources.classList.add("hidden");
    return;
  }
  elLLMSources.innerHTML = "";
  for (const s of sources) {
    const a = document.createElement("a");
    a.className = "llm-source-chip";
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = s.title;

    const img = document.createElement("img");
    img.className = "llm-source-icon";
    img.alt = "";
    applyIconSrc(img, faviconUrlFor(s.url, state.apps || []), s.host || s.title);

    const span = document.createElement("span");
    span.textContent = s.host || s.title;

    a.append(img, span);
    elLLMSources.append(a);
  }
  elLLMSources.classList.remove("hidden");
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

// --- Sheets (All Apps, Weather Forecast, Pluggable Notes, Settings) ---

function openSheet(kind: "apps" | "notes" | "settings" | "weather"): void {
  if (kind === "notes" && !state.config.notesEnabled) return;
  if (kind === "weather" && !state.weather) return;
  setCommandPopover("none");
  profileMenuOpen = false;
  renderProfileSwitcher();

  activeSheet = kind;
  elSheetHeaderActions.innerHTML = "";
  elSheet.classList.toggle("sheet-settings", kind === "settings");
  elSheetBackdrop.classList.remove("hidden");
  elSheet.classList.remove("hidden");
  if (kind === "apps") renderAppsSheet();
  if (kind === "notes") void renderNotesSheet();
  if (kind === "weather") renderWeatherSheet();
  if (kind === "settings") {
    settingsTab = isExtensionContext() && !loadExtensionConfig().serverUrl ? "sync" : settingsTab;
    void renderSettingsSheet();
  }
}

function closeSheet(): void {
  activeSheet = null;
  appsEditMode = false;
  appsFilterQuery = "";
  editingAppId = null;
  elSheet.classList.remove("sheet-settings");
  elSheetBackdrop.classList.add("hidden");
  elSheet.classList.add("hidden");
  elSheetHeaderActions.innerHTML = "";
  elSheetBody.innerHTML = "";
}

function renderAppsSheet(): void {
  const prof = activeProfile();
  elSheetTitle.textContent = availableProfiles().length > 1 ? `Apps (${prof.name})` : "All apps";

  elSheetHeaderActions.innerHTML = "";
  const editToggle = document.createElement("button");
  editToggle.type = "button";
  editToggle.className = appsEditMode ? "btn active" : "btn";
  editToggle.textContent = appsEditMode ? "Done" : "Edit";
  editToggle.addEventListener("click", () => {
    appsEditMode = !appsEditMode;
    if (!appsEditMode) editingAppId = null;
    renderAppsSheet();
  });
  elSheetHeaderActions.append(editToggle);

  elSheetBody.innerHTML = "";

  const allApps = appsForProfile(prof.id);
  if (allApps.length === 0) {
    const p = document.createElement("p");
    p.style.color = "var(--text-secondary)";
    p.textContent = "No services discovered yet. Configure Kubernetes, VerandaEntry CRDs, Docker, or static apps in veranda.yaml.";
    elSheetBody.append(p);
    return;
  }

  // Filter input
  const filterIn = document.createElement("input");
  filterIn.type = "search";
  filterIn.className = "sheet-filter";
  filterIn.placeholder = "Filter apps by name, category, or bang";
  filterIn.value = appsFilterQuery;
  filterIn.addEventListener("input", () => {
    appsFilterQuery = filterIn.value;
    renderAppsList(listContainer, allApps);
  });
  elSheetBody.append(filterIn);

  const listContainer = document.createElement("div");
  listContainer.style.display = "flex";
  listContainer.style.flexDirection = "column";
  listContainer.style.gap = "18px";
  elSheetBody.append(listContainer);

  renderAppsList(listContainer, allApps);
}

function renderAppsList(container: HTMLElement, allApps: AppItem[]): void {
  container.innerHTML = "";
  const q = appsFilterQuery.trim().toLowerCase();
  const filtered = q
    ? allApps.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          (a.category || "").toLowerCase().includes(q) ||
          (a.bang || "").toLowerCase().includes(q) ||
          (a.description || "").toLowerCase().includes(q)
      )
    : allApps;

  if (filtered.length === 0) {
    const p = document.createElement("p");
    p.style.color = "var(--text-muted)";
    p.textContent = "No matching apps.";
    container.append(p);
    return;
  }

  const groups = new Map<string, AppItem[]>();
  for (const app of filtered) {
    const cat = app.category || "Apps";
    const list = groups.get(cat) || [];
    list.push(app);
    groups.set(cat, list);
  }

  for (const [catName, catApps] of groups) {
    const section = document.createElement("section");
    section.className = "group-section";

    const h = document.createElement("h3");
    h.className = "group-heading";
    h.textContent = catName;

    const grid = document.createElement("div");
    grid.className = "apps-grid";

    for (const app of catApps) {
      const wrap = document.createElement("div");
      wrap.className = "app-card-wrap";

      const card = document.createElement("a");
      card.className = "app-card";
      card.href = app.url;
      card.addEventListener("click", (ev) => {
        if (appsEditMode) {
          ev.preventDefault();
          editingAppId = editingAppId === app.id ? null : app.id;
          renderAppsList(container, allApps);
          return;
        }
        trackLaunch({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl });
      });

      const img = document.createElement("img");
      img.className = "dock-icon";
      img.alt = "";
      applyIconSrc(img, app.iconUrl, app.name);

      const info = document.createElement("div");
      info.className = "app-card-info";
      const name = document.createElement("span");
      name.className = "app-card-name";
      name.textContent = app.name;
      info.append(name);

      if (app.description || appsEditMode) {
        const meta = document.createElement("span");
        meta.className = "app-card-meta";
        if (appsEditMode) {
          const tags: string[] = [];
          if (app.dock === "include") tags.push("pinned");
          if (app.dock === "exclude") tags.push("hidden dock");
          if (app.search === "exclude") tags.push("hidden search");
          tags.push(`w:${app.weight}`);
          meta.textContent = tags.join(" · ");
        } else {
          meta.textContent = app.description || "";
        }
        if (meta.textContent) info.append(meta);
      }

      card.append(img, info);

      if (!appsEditMode && app.bang) {
        const bangPill = document.createElement("span");
        bangPill.className = "app-bang-pill";
        bangPill.textContent = `!${app.bang}`;
        card.append(bangPill);
      }

      if (appsEditMode) {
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
        card.append(pin);
      }

      if (app.status === "degraded" || app.status === "down") {
        const dot = document.createElement("span");
        dot.className = `status-dot ${app.status}`;
        card.append(dot);
      }
      wrap.append(card);

      if (appsEditMode && editingAppId === app.id) {
        wrap.append(renderAppOverrideEditor(app));
      }

      grid.append(wrap);
    }

    section.append(h, grid);
    container.append(section);
  }
}

function renderAppOverrideEditor(app: AppItem): HTMLElement {
  const ed = document.createElement("div");
  ed.className = "app-editor";

  // Category
  const catRow = document.createElement("div");
  catRow.className = "app-editor-row";
  const catLbl = document.createElement("span");
  catLbl.textContent = "Category";
  const catIn = document.createElement("input");
  catIn.type = "text";
  catIn.className = "mini-input";
  catIn.style.width = "120px";
  catIn.value = app.category || "";
  catIn.addEventListener("change", () => {
    setAppOverride(app.id, { category: catIn.value.trim() });
    renderAppsSheet();
  });
  catRow.append(catLbl, catIn);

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

  ed.append(catRow, dockRow, searchRow, weightRow, resetRow);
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

function weatherGlyph(icon: string): string {
  switch (icon) {
    case "sun":
      return "☀";
    case "partly":
      return "⛅";
    case "cloud":
      return "☁";
    case "fog":
      return "〰";
    case "rain":
      return "☂";
    case "snow":
      return "❄";
    case "storm":
      return "⚡";
    default:
      return "•";
  }
}

function renderWeatherSheet(): void {
  const w = state.weather;
  if (!w) return;
  elSheetTitle.textContent = w.location ? `Weather · ${w.location}` : "Weather";
  elSheetBody.innerHTML = "";

  // Hero
  const hero = document.createElement("div");
  hero.className = "weather-hero";
  const left = document.createElement("div");
  const temp = document.createElement("div");
  temp.className = "weather-temp-lg";
  temp.textContent = `${w.tempC}°C`;
  const cond = document.createElement("div");
  cond.className = "weather-cond-lg";
  cond.textContent = `${w.condition} · Feels like ${w.feelsLikeC}°C`;
  left.append(temp, cond);
  hero.append(left);
  elSheetBody.append(hero);

  // Stats grid
  const stats = document.createElement("div");
  stats.className = "weather-stats";
  const addStat = (label: string, val: string) => {
    const box = document.createElement("div");
    box.className = "weather-stat";
    const l = document.createElement("span");
    l.className = "weather-stat-label";
    l.textContent = label;
    const v = document.createElement("span");
    v.className = "weather-stat-val";
    v.textContent = val;
    box.append(l, v);
    stats.append(box);
  };
  if (w.humidity) addStat("Humidity", `${w.humidity}%`);
  if (w.windKmh !== undefined) addStat("Wind", `${w.windKmh} km/h`);
  if (w.precipProb !== undefined) addStat("Precipitation", `${w.precipProb}%`);
  if (w.sunrise && w.sunset) addStat("Daylight", `${w.sunrise} / ${w.sunset}`);
  if (stats.childElementCount > 0) elSheetBody.append(stats);

  // Hourly strip
  if (w.hourly && w.hourly.length > 0) {
    const blk = document.createElement("div");
    blk.className = "settings-block";
    const lbl = document.createElement("div");
    lbl.className = "settings-label";
    lbl.textContent = "Next 12 hours";
    const strip = document.createElement("div");
    strip.className = "weather-hourly";
    for (const h of w.hourly) {
      const card = document.createElement("div");
      card.className = "weather-hour-card";
      const tm = document.createElement("span");
      tm.className = "weather-hour-time";
      tm.textContent = h.time;
      const ic = document.createElement("span");
      ic.textContent = weatherGlyph(h.icon);
      const tp = document.createElement("strong");
      tp.textContent = `${h.tempC}°`;
      const pr = document.createElement("span");
      pr.className = "weather-hour-precip";
      pr.textContent = h.precipProb >= 15 ? `${h.precipProb}%` : "";
      card.append(tm, ic, tp, pr);
      strip.append(card);
    }
    blk.append(lbl, strip);
    elSheetBody.append(blk);
  }

  // 5-day forecast
  if (w.daily && w.daily.length > 0) {
    const blk = document.createElement("div");
    blk.className = "settings-block";
    const lbl = document.createElement("div");
    lbl.className = "settings-label";
    lbl.textContent = "5-day forecast";
    const list = document.createElement("div");
    list.className = "weather-daily";

    const globalMin = Math.min(...w.daily.map((d) => d.minC));
    const globalMax = Math.max(...w.daily.map((d) => d.maxC));
    const span = Math.max(1, globalMax - globalMin);

    for (const d of w.daily) {
      const row = document.createElement("div");
      row.className = "weather-day-row";
      const day = document.createElement("span");
      day.textContent = d.day;
      const ic = document.createElement("span");
      ic.textContent = weatherGlyph(d.icon);
      const lo = document.createElement("span");
      lo.style.color = "var(--text-muted)";
      lo.textContent = `${d.minC}°`;

      const track = document.createElement("div");
      track.className = "weather-bar-track";
      const fill = document.createElement("div");
      fill.className = "weather-bar-fill";
      const leftPct = ((d.minC - globalMin) / span) * 100;
      const widthPct = Math.max(12, ((d.maxC - d.minC) / span) * 100);
      fill.style.left = `${leftPct}%`;
      fill.style.width = `${Math.min(100 - leftPct, widthPct)}%`;
      track.append(fill);

      const hi = document.createElement("strong");
      hi.style.textAlign = "right";
      hi.textContent = `${d.maxC}°`;

      row.append(day, ic, lo, track, hi);
      list.append(row);
    }
    blk.append(lbl, list);
    elSheetBody.append(blk);
  }
}

async function renderNotesSheet(): Promise<void> {
  const provider = state.config.notesProvider
    ? state.config.notesProvider.charAt(0).toUpperCase() + state.config.notesProvider.slice(1)
    : "Notes";
  elSheetTitle.textContent = `Notes (${provider})`;
  elSheetBody.innerHTML = "";

  const textarea = document.createElement("textarea");
  textarea.className = "note-composer";
  textarea.placeholder = `Write a quick note to ${provider}`;

  const actionsRow = document.createElement("div");
  actionsRow.className = "field-row";
  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "btn";
  saveBtn.textContent = `Save to ${provider}`;
  actionsRow.append(saveBtn);

  const listWrap = document.createElement("div");
  listWrap.className = "settings-block";

  const refreshNotes = async () => {
    listWrap.innerHTML = "";
    const notes = await listNotes();
    if (notes.length === 0) return;
    const lbl = document.createElement("div");
    lbl.className = "settings-label";
    lbl.textContent = "Recent notes";
    listWrap.append(lbl);
    for (const n of notes) {
      const card = document.createElement("div");
      card.className = "note-card";
      card.textContent = n.text;
      listWrap.append(card);
    }
  };

  saveBtn.addEventListener("click", async () => {
    const text = textarea.value.trim();
    if (!text) return;
    saveBtn.disabled = true;
    const ok = await createNote(text);
    saveBtn.disabled = false;
    if (ok) {
      textarea.value = "";
      showToast(`Saved note to ${provider}`);
      await refreshNotes();
    } else {
      showToast("Could not save note");
    }
  });

  elSheetBody.append(textarea, actionsRow, listWrap);
  window.setTimeout(() => textarea.focus(), 40);
  await refreshNotes();
}

const SETTINGS_ICONS: Record<string, string> = {
  wallpaper: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  dock: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 16h10"/></svg>`,
  bangs: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>`,
  sync: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l2-2a5 5 0 0 0-7.07-7.07l-1.15 1.15"/><path d="M14 11a5 5 0 0 0-7.54-.54l-2 2a5 5 0 0 0 7.07 7.07l1.15-1.15"/></svg>`,
};

function makePaneHeader(title: string, desc: string): HTMLElement {
  const head = document.createElement("div");
  head.className = "settings-pane-head";
  const h = document.createElement("h3");
  h.className = "settings-pane-title";
  h.textContent = title;
  const p = document.createElement("p");
  p.className = "settings-pane-desc";
  p.textContent = desc;
  head.append(h, p);
  return head;
}

function makeSettingsCard(rows: HTMLElement[]): HTMLElement {
  const card = document.createElement("div");
  card.className = "settings-card";
  for (const r of rows) card.append(r);
  return card;
}

async function renderSettingsSheet(): Promise<void> {
  elSheetTitle.textContent = "Settings";
  elSheetHeaderActions.innerHTML = "";
  elSheetBody.innerHTML = "";

  const layout = document.createElement("div");
  layout.className = "settings-layout";

  const nav = document.createElement("nav");
  nav.className = "settings-nav";
  nav.setAttribute("aria-label", "Settings sections");

  const tabs: Array<{ id: typeof settingsTab; label: string }> = [
    { id: "wallpaper", label: "Wallpaper" },
    { id: "clock", label: "Clock" },
    { id: "dock", label: "Dock" },
    { id: "bangs", label: "Bangs" },
    { id: "sync", label: isExtensionContext() ? "Extension" : "Sync & Account" },
  ];

  for (const t of tabs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = settingsTab === t.id ? "settings-nav-btn active" : "settings-nav-btn";
    btn.innerHTML = `${SETTINGS_ICONS[t.id]}<span></span>`;
    (btn.lastElementChild as HTMLElement).textContent = t.label;
    btn.addEventListener("click", () => {
      settingsTab = t.id;
      void renderSettingsSheet();
    });
    nav.append(btn);
  }

  const pane = document.createElement("div");
  pane.className = "settings-pane";

  if (settingsTab === "wallpaper") {
    pane.append(makePaneHeader("Wallpaper & Atmosphere", "Choose a curated depth scene or upload your own background."));

    const wallGrid = document.createElement("div");
    wallGrid.className = "wall-grid";

    for (const wall of allWallpapers()) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isSelected = wall.id === state.prefs.wallpaperId;
      btn.className = isSelected ? "wall-card selected" : "wall-card";
      const img = document.createElement("img");
      img.alt = wall.name;
      if (wall.source === "immich" || wall.source === "folder") {
        void resolveProtectedImageUrl(wall.bgUrl).then((src) => {
          if (src) img.src = src;
        });
      } else {
        img.src = wall.bgUrl;
      }
      btn.append(img);

      if (wall.fgUrl) {
        const depthBadge = document.createElement("span");
        depthBadge.className = "wall-card-badge";
        depthBadge.textContent = "Depth";
        btn.append(depthBadge);
      }
      if (isSelected) {
        const check = document.createElement("span");
        check.className = "wall-card-check";
        check.textContent = "✓";
        btn.append(check);
      }

      const label = document.createElement("span");
      label.className = "wall-card-name";
      label.textContent = wall.name;
      btn.append(label);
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
      delBtn.textContent = "Remove custom";
      delBtn.addEventListener("click", async () => {
        await deleteLocalWallpaper(state.prefs.wallpaperId);
        localWallpapers = await listLocalWallpapers();
        updatePrefs({ wallpaperId: "alpine-dusk" });
        void renderWallpaper();
        void renderSettingsSheet();
      });
      uploadRow.append(delBtn);
    }

    const toneCard = makeSettingsCard([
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
        },
        "Automatically matches light and dark wallpapers"
      ),
      makeToggle(
        "Late-night dim",
        state.prefs.autoNightDim,
        (v) => {
          updatePrefs({ autoNightDim: v });
          void renderWallpaper();
        },
        "Softens wallpaper brightness after nightfall"
      ),
    ]);

    pane.append(wallGrid, uploadRow, toneCard);
  } else if (settingsTab === "clock") {
    pane.append(makePaneHeader("Clock & Depth", "Tune typography, skyline tucking, size, and format."));

    const styleCard = makeSettingsCard([
      makeToggle("Show clock", state.prefs.clockVisible, (v) => {
        updatePrefs({ clockVisible: v });
        renderClockAndDate();
      }),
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
      makeToggle("24-hour time", state.prefs.clock24h, (v) => {
        updatePrefs({ clock24h: v });
        renderClockAndDate();
      }),
    ]);

    const depthCard = makeSettingsCard([
      makeToggle(
        "Depth cutout",
        state.prefs.clockDepth !== false,
        (v) => {
          updatePrefs({ clockDepth: v });
          void renderWallpaper();
        },
        "Tuck digits behind foreground mountains and trees"
      ),
      makeToggle(
        "Atmospheric fade",
        state.prefs.clockFade !== false,
        (v) => {
          updatePrefs({ clockFade: v });
          void renderWallpaper();
        },
        "Subtle vertical glass gradient across digits"
      ),
      makeSlider("Vertical tuck", state.prefs.clockOffset || 0, -10, 10, 1, (v) => `${v > 0 ? "+" : ""}${v}`, (v) => {
        updatePrefs({ clockOffset: v });
        layoutClockToScene();
      }),
      makeSlider("Clock size", state.prefs.clockScale || 100, 75, 125, 5, (v) => `${v}%`, (v) => {
        updatePrefs({ clockScale: v });
        layoutClockToScene();
      }),
    ]);

    pane.append(styleCard, depthCard);
  } else if (settingsTab === "dock") {
    pane.append(makePaneHeader("Dock Layout", "Control how many pinned and recently opened apps appear on the dock."));
    const { maxPinned, recentCount } = effectiveDockLimits();

    const dockCard = makeSettingsCard([
      makeSlider(
        "Max pinned apps",
        maxPinned,
        4,
        14,
        1,
        (v) => String(v),
        (v) => {
          updatePrefs({ dockMaxPinned: v });
          renderDock();
        },
        "Apps with dock: include sorted by weight"
      ),
      makeSlider(
        "Recent apps after divider",
        recentCount,
        0,
        6,
        1,
        (v) => String(v),
        (v) => {
          updatePrefs({ dockRecentCount: v });
          renderDock();
        },
        "Recently visited non-pinned apps shown after |"
      ),
    ]);

    const tipCard = document.createElement("div");
    tipCard.className = "settings-card";
    const tipBody = document.createElement("div");
    tipBody.className = "settings-card-body";
    const tipText = document.createElement("span");
    tipText.className = "row-sub";
    tipText.textContent = "Tip: Open All Apps and click Edit in the header to pin, hide, or change weight and category for any app.";
    tipBody.append(tipText);
    tipCard.append(tipBody);

    pane.append(dockCard, tipCard);
  } else if (settingsTab === "bangs") {
    pane.append(
      makePaneHeader(
        "Custom Bangs",
        "Include {query} in the URL to make a searchable bang, or omit it for a quick open-only shortcut."
      )
    );

    const addCard = document.createElement("div");
    addCard.className = "settings-card";
    const addBody = document.createElement("div");
    addBody.className = "settings-card-body";

    const trigIn = document.createElement("input");
    trigIn.className = "text-input";
    trigIn.placeholder = "Trigger (e.g. docs)";
    const nameIn = document.createElement("input");
    nameIn.className = "text-input";
    nameIn.placeholder = "Name (e.g. Go Docs)";
    const urlIn = document.createElement("input");
    urlIn.className = "text-input";
    urlIn.style.flex = "2 1 240px";
    urlIn.placeholder = "https://pkg.go.dev/search?q={query}";
    const addBangBtn = document.createElement("button");
    addBangBtn.type = "button";
    addBangBtn.className = "btn active";
    addBangBtn.textContent = "Add bang";
    addBangBtn.addEventListener("click", () => {
      const trigger = trigIn.value.trim().replace(/^!/, "").toLowerCase();
      const name = nameIn.value.trim() || trigger;
      const urlTemplate = urlIn.value.trim();
      if (!trigger || !urlTemplate) return;
      const next = [...(state.prefs.customBangs || []).filter((b) => b.trigger !== trigger), { trigger, name, urlTemplate }];
      updatePrefs({ customBangs: next });
      state.bangs = [
        ...state.bangs.filter((b) => b.trigger !== trigger),
        { trigger, name, urlTemplate, searchable: urlTemplate.includes("{query}"), source: "custom" },
      ];
      void renderSettingsSheet();
    });

    const row1 = document.createElement("div");
    row1.className = "field-row";
    row1.append(trigIn, nameIn);
    const row2 = document.createElement("div");
    row2.className = "field-row";
    row2.append(urlIn, addBangBtn);
    addBody.append(row1, row2);
    addCard.append(addBody);
    pane.append(addCard);

    if ((state.prefs.customBangs || []).length > 0) {
      const listBlock = document.createElement("div");
      listBlock.className = "settings-block";
      const lbl = document.createElement("div");
      lbl.className = "settings-label";
      lbl.textContent = "Your custom bangs";
      listBlock.append(lbl);

      for (const cb of state.prefs.customBangs || []) {
        const item = document.createElement("div");
        item.className = "list-item";
        const main = document.createElement("div");
        main.className = "list-item-main";
        const tag = document.createElement("span");
        tag.className = "bang-pill-tag";
        tag.textContent = `!${cb.trigger}`;
        const txt = document.createElement("div");
        txt.className = "list-item-text";
        const strong = document.createElement("strong");
        strong.textContent = `${cb.name} · ${cb.urlTemplate.includes("{query}") ? "Search" : "Open"}`;
        const sub = document.createElement("span");
        sub.textContent = cb.urlTemplate;
        txt.append(strong, sub);
        main.append(tag, txt);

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
        item.append(main, rm);
        listBlock.append(item);
      }
      pane.append(listBlock);
    }
  } else if (settingsTab === "sync") {
    if (isExtensionContext()) {
      pane.append(makePaneHeader("Browser Extension", "Connect this browser to your Veranda server for background sync."));
      const extCfg = loadExtensionConfig();

      const connCard = document.createElement("div");
      connCard.className = "settings-card";
      const connBody = document.createElement("div");
      connBody.className = "settings-card-body";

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
      saveExtBtn.className = "btn active";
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
      connBody.append(row);
      connCard.append(connBody);

      const profRow = document.createElement("div");
      profRow.className = "toggle-row";
      const profMeta = document.createElement("div");
      profMeta.className = "row-meta";
      const profTitle = document.createElement("span");
      profTitle.className = "row-title";
      profTitle.textContent = "Default profile for this browser";
      const profSub = document.createElement("span");
      profSub.className = "row-sub";
      profSub.textContent = "Pin a profile on this device without affecting other devices";
      profMeta.append(profTitle, profSub);

      const profSel = document.createElement("select");
      profSel.className = "mini-select";
      const autoOpt = document.createElement("option");
      autoOpt.value = "auto";
      autoOpt.textContent = "Auto (schedule or synced)";
      autoOpt.selected = !extCfg.defaultProfile || extCfg.defaultProfile === "auto";
      profSel.append(autoOpt);
      for (const p of availableProfiles()) {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = p.name;
        opt.selected = extCfg.defaultProfile === p.id;
        profSel.append(opt);
      }
      profSel.addEventListener("change", () => {
        saveExtensionConfig({ ...loadExtensionConfig(), defaultProfile: profSel.value });
        sessionProfile = profSel.value === "auto" ? null : profSel.value;
        renderProfileSwitcher();
        renderDock();
        showToast("Default browser profile updated");
      });
      profRow.append(profMeta, profSel);

      const hasPerm = await hasBrowserHistoryPermission();
      const histToggle = makeToggle(
        "Browser history and bookmarks",
        Boolean(extCfg.browserHistoryEnabled && hasPerm),
        async (v) => {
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
        },
        "Suggest previously visited sites with local favicons"
      );

      pane.append(connCard, makeSettingsCard([profRow, histToggle]));
    } else {
      pane.append(
        makePaneHeader(
          "Sync & Account",
          "Create Personal API tokens for the 0 ms browser extension or address-bar search."
        )
      );

      const tokCard = document.createElement("div");
      tokCard.className = "settings-card";
      const tokBody = document.createElement("div");
      tokBody.className = "settings-card-body";

      const nameInput = document.createElement("input");
      nameInput.className = "text-input";
      nameInput.placeholder = "Token name (e.g. Work MacBook)";
      const genBtn = document.createElement("button");
      genBtn.type = "button";
      genBtn.className = "btn active";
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
          const main = document.createElement("div");
          main.className = "list-item-text";
          const strong = document.createElement("strong");
          strong.textContent = t.name;
          const sub = document.createElement("span");
          sub.textContent = `Prefix ${t.prefix}`;
          main.append(strong, sub);

          const rev = document.createElement("button");
          rev.type = "button";
          rev.className = "btn";
          rev.textContent = "Revoke";
          rev.addEventListener("click", async () => {
            await deleteToken(t.id);
            await refreshTokenList();
          });
          row.append(main, rev);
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
        box.style.display = "flex";
        box.style.alignItems = "center";
        box.style.justifyContent = "space-between";
        box.style.gap = "10px";
        const codeSpan = document.createElement("span");
        codeSpan.textContent = res.plaintext;
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "btn";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", () => {
          void navigator.clipboard?.writeText(res.plaintext);
          showToast("Token copied");
        });
        box.append(codeSpan, copyBtn);
        newTokContainer.append(box);
        await refreshTokenList();
      });

      const row = document.createElement("div");
      row.className = "field-row";
      row.append(nameInput, genBtn);
      tokBody.append(row, newTokContainer);
      tokCard.append(tokBody);
      pane.append(tokCard, listContainer);
      void refreshTokenList();

      if (state.config.authMode === "oidc" && state.user.authenticated) {
        const accRow = document.createElement("div");
        accRow.className = "toggle-row";
        const meta = document.createElement("div");
        meta.className = "row-meta";
        const title = document.createElement("span");
        title.className = "row-title";
        title.textContent = state.user.name || "Signed in";
        const sub = document.createElement("span");
        sub.className = "row-sub";
        sub.textContent = state.user.email || "OIDC session active";
        meta.append(title, sub);
        const outBtn = document.createElement("button");
        outBtn.type = "button";
        outBtn.className = "btn";
        outBtn.textContent = "Sign out";
        outBtn.addEventListener("click", async () => {
          await logout();
          window.location.reload();
        });
        accRow.append(meta, outBtn);
        pane.append(makeSettingsCard([accRow]));
      }
    }
  }

  layout.append(nav, pane);
  elSheetBody.append(layout);
}

function makeSegmented<T extends string>(
  label: string,
  current: T,
  options: Array<{ id: T; label: string }>,
  onChange: (val: T) => void,
  subtitle?: string
): HTMLElement {
  const row = document.createElement("div");
  row.className = "toggle-row";
  const meta = document.createElement("div");
  meta.className = "row-meta";
  const text = document.createElement("span");
  text.className = "row-title";
  text.textContent = label;
  meta.append(text);
  if (subtitle) {
    const sub = document.createElement("span");
    sub.className = "row-sub";
    sub.textContent = subtitle;
    meta.append(sub);
  }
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
  row.append(meta, seg);
  return row;
}

function makeSlider(
  label: string,
  value: number,
  min: number,
  max: number,
  step: number,
  fmt: (v: number) => string,
  onChange: (v: number) => void,
  subtitle?: string
): HTMLElement {
  const row = document.createElement("div");
  row.className = "toggle-row";
  const meta = document.createElement("div");
  meta.className = "row-meta";
  const text = document.createElement("span");
  text.className = "row-title";
  text.textContent = label;
  meta.append(text);
  if (subtitle) {
    const sub = document.createElement("span");
    sub.className = "row-sub";
    sub.textContent = subtitle;
    meta.append(sub);
  }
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
  row.append(meta, wrap);
  return row;
}

function makeToggle(label: string, checked: boolean, onChange: (v: boolean) => void, subtitle?: string): HTMLElement {
  const row = document.createElement("label");
  row.className = "toggle-row";
  const meta = document.createElement("div");
  meta.className = "row-meta";
  const text = document.createElement("span");
  text.className = "row-title";
  text.textContent = label;
  meta.append(text);
  if (subtitle) {
    const sub = document.createElement("span");
    sub.className = "row-sub";
    sub.textContent = subtitle;
    meta.append(sub);
  }
  const sw = document.createElement("span");
  sw.className = "switch";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  input.addEventListener("change", () => onChange(input.checked));
  const track = document.createElement("span");
  track.className = "switch-track";
  sw.append(input, track);
  row.append(meta, sw);
  return row;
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
  elSceneBg.addEventListener("load", () => layoutClockToScene());

  elDateWeatherPill.addEventListener("click", () => {
    if (state.weather) openSheet("weather");
  });

  elAuthBtn.addEventListener("click", () => {
    window.location.href = loginUrl;
  });
  elNotesBtn.addEventListener("click", () => openSheet("notes"));
  elAppsBtn.addEventListener("click", () => openSheet("apps"));
  elSettingsBtn.addEventListener("click", () => openSheet("settings"));
  elSheetClose.addEventListener("click", closeSheet);
  elSheetBackdrop.addEventListener("click", closeSheet);

  elHelpBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setCommandPopover(commandPopover === "help" ? "none" : "help");
  });

  elActiveChipClear.addEventListener("click", () => {
    setActiveChip(null);
    elCmdInput.focus();
    updateCommandUI();
  });

  elLLMClose.addEventListener("click", () => {
    setCommandPopover("none");
  });

  elMediaDismiss.addEventListener("click", () => {
    if (state.media?.title) mediaDismissedTitle = state.media.title;
    elMediaPill.classList.add("hidden");
  });

  // Dismiss command popovers & profile dropdown cleanly on outside click
  document.addEventListener("mousedown", (e) => {
    const target = e.target as Node;
    if (profileMenuOpen && !elProfileSwitcher.contains(target)) {
      profileMenuOpen = false;
      renderProfileSwitcher();
    }
    if (commandPopover !== "none" && !elCmdZone.contains(target)) {
      setCommandPopover("none");
    }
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
    if (e.key === "ArrowDown" && currentSuggestions.length > 0 && commandPopover === "suggestions") {
      e.preventDefault();
      selectedSuggestionIndex = (selectedSuggestionIndex + 1) % currentSuggestions.length;
      renderSuggestions();
    } else if (e.key === "ArrowUp" && currentSuggestions.length > 0 && commandPopover === "suggestions") {
      e.preventDefault();
      selectedSuggestionIndex = (selectedSuggestionIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
      renderSuggestions();
    } else if (e.key === "Escape") {
      if (commandPopover !== "none") {
        setCommandPopover("none");
        return;
      }
      setActiveChip(null);
      elCmdInput.value = "";
      elCmdInput.blur();
      updateCommandUI();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (activeSheet) {
        closeSheet();
        return;
      }
      if (profileMenuOpen) {
        profileMenuOpen = false;
        renderProfileSwitcher();
        return;
      }
      if (commandPopover !== "none") {
        setCommandPopover("none");
        return;
      }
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

  // Unused import guard for findBangByTrigger (used in future quick lookups)
  void findBangByTrigger;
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
