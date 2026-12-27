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
  clearHistoryRemote,
  executeCustomCommand,
  fetchState,
  pushPrefs,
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
import { applyIconSrc, el } from "./dom";
import {
  canonicalUrl,
  clearLocalHistory,
  faviconUrlFor,
  hostOfUrl,
  loadLocalHistory,
  mergeHistory,
  recordVisit,
  saveLocalHistory,
  searchBrowserHistory,
  syncBrowserHistory,
} from "./history";
import { renderAppsSheet, type AppsSheetState } from "./sheets/apps";
import { renderNotesSheet } from "./sheets/notes";
import { renderSettingsSheet, type SettingsTab } from "./sheets/settings";
import { renderWeatherSheet } from "./sheets/weather";
import {
  isExtensionContext,
  isPrefsDirty,
  listLocalWallpapers,
  loadCachedState,
  loadExtensionConfig,
  saveBootHint,
  saveCachedState,
  saveLocalPrefs,
  syncExtensionSearchConfig,
} from "./storage";
import type {
  AISource,
  AppItem,
  BangItem,
  ClockStyle,
  CommandMeta,
  HistoryEntry,
  Prefs,
  Profile,
  ProfileSchedule,
  SceneItem,
  Tone,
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
let settingsTab: SettingsTab = "wallpaper";
const appsSheetState: AppsSheetState = { editMode: false, filterQuery: "", editingAppId: null };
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

// Exact OpenType hhea/OS2 cap-height and CSS baseline ratios at line-height: 1.0
const CLOCK_FONT_METRICS: Record<ClockStyle, { capRatio: number; baselineRatio: number; widthClamp: number }> = {
  oswald: { capRatio: 0.81, baselineRatio: 0.952, widthClamp: 0.34 },
  editorial: { capRatio: 0.72, baselineRatio: 0.84, widthClamp: 0.34 },
  minimal: { capRatio: 0.728, baselineRatio: 0.864, widthClamp: 0.27 },
};

// --- DOM References ---
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const elNavProgress = byId<HTMLElement>("nav-progress");
const elSceneBg = byId<HTMLImageElement>("scene-bg");
const elSceneFg = byId<HTMLImageElement>("scene-fg");
const elClockWrap = byId<HTMLElement>("clock-wrap");
const elClock = byId<HTMLTimeElement>("clock");
const elDateWeatherPill = byId<HTMLButtonElement>("date-weather-pill");
const elDate = byId<HTMLElement>("date-text");
const elWeatherSep = byId<HTMLElement>("weather-sep");
const elWeather = byId<HTMLElement>("weather-text");
const elAmbientPills = byId<HTMLElement>("ambient-pills");
const elProfileSwitcher = byId<HTMLElement>("profile-switcher");
const elAuthBtn = byId<HTMLButtonElement>("auth-btn");
const elNotesBtn = byId<HTMLButtonElement>("notes-btn");
const elAppsBtn = byId<HTMLButtonElement>("apps-btn");
const elSettingsBtn = byId<HTMLButtonElement>("settings-btn");
const elMediaPill = byId<HTMLElement>("media-pill");
const elMediaText = byId<HTMLElement>("media-text");
const elMediaDismiss = byId<HTMLButtonElement>("media-dismiss");
const elCmdZone = byId<HTMLElement>("command-zone");
const elCmdForm = byId<HTMLFormElement>("command-form");
const elCmdInput = byId<HTMLInputElement>("command-input");
const elCmdPrefix = byId<HTMLElement>("command-prefix");
const elActiveChip = byId<HTMLElement>("active-chip");
const elActiveChipIcon = byId<HTMLImageElement>("active-chip-icon");
const elActiveChipLabel = byId<HTMLElement>("active-chip-label");
const elActiveChipClear = byId<HTMLButtonElement>("active-chip-clear");
const elCmdHint = byId<HTMLElement>("command-hint");
const elHelpBtn = byId<HTMLButtonElement>("help-btn");
const elHelpPopover = byId<HTMLElement>("help-popover");
const elCmdPanel = byId<HTMLElement>("command-panel");
const elLLMCard = byId<HTMLElement>("llm-card");
const elLLMTitle = byId<HTMLElement>("llm-card-title");
const elLLMBody = byId<HTMLElement>("llm-card-body");
const elLLMSources = byId<HTMLElement>("llm-sources");
const elLLMClose = byId<HTMLButtonElement>("llm-card-close");
const elDock = byId<HTMLElement>("dock");
const elDockTooltip = byId<HTMLElement>("dock-tooltip");
const elSheetBackdrop = byId<HTMLElement>("sheet-backdrop");
const elSheet = byId<HTMLElement>("sheet");
const elSheetTitle = byId<HTMLElement>("sheet-title");
const elSheetHeaderActions = byId<HTMLElement>("sheet-header-actions");
const elSheetBody = byId<HTMLElement>("sheet-body");
const elSheetClose = byId<HTMLButtonElement>("sheet-close");
const elToast = byId<HTMLElement>("toast");

// --- 0 ms Synchronous Initial Render ---
renderAll();
startClockTicker();
bindEvents();
handleInitialQueryParams();
focusCommandInput();
requestAnimationFrame(() => focusCommandInput());
window.setTimeout(() => focusCommandInput(), 120);

// --- Background Hydration ---
if (isExtensionContext()) {
  syncExtensionSearchConfig(loadExtensionConfig());
  void hydrateBrowserHistory(false);
}
void listLocalWallpapers().then((walls) => {
  localWallpapers = walls;
  if (state.prefs.wallpaperId.startsWith("local:")) void renderWallpaper();
});

void syncFromServer();

if ("serviceWorker" in navigator && !isExtensionContext()) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

// --- Profiles & Schedule Resolution ---

function availableProfiles(): Profile[] {
  return state.profiles && state.profiles.length > 0 ? state.profiles : DEFAULT_PROFILES;
}

function matchesSchedule(sched: ProfileSchedule | undefined, now: Date): boolean {
  if (!sched) return false;
  const dayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  if (sched.days && sched.days.length > 0) {
    const allowed = sched.days.map((d) => d.trim().toLowerCase().slice(0, 3));
    if (!allowed.includes(dayNames[now.getDay()])) return false;
  }
  if (!sched.start || !sched.end) return Boolean(sched.days && sched.days.length > 0);

  const parseHM = (s: string): number | null => {
    const parts = s.split(":");
    if (parts.length !== 2) return null;
    const h = Number.parseInt(parts[0], 10);
    const m = Number.parseInt(parts[1], 10);
    return Number.isNaN(h) || Number.isNaN(m) ? null : h * 60 + m;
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

  const fromSession = find(sessionProfile);
  if (fromSession) return fromSession;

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

  return list.find((p) => matchesSchedule(p.schedule, new Date())) || list[0];
}

// --- App Resolution & Dock Computation ---

function appsForProfile(profileId: string): AppItem[] {
  const overrides = state.prefs.appOverrides || {};
  const out: AppItem[] = [];

  for (const base of state.apps || []) {
    const ov = overrides[base.id];
    const effectiveProfiles = ov?.profiles && ov.profiles.length > 0 ? ov.profiles : base.profiles;
    if (effectiveProfiles && effectiveProfiles.length > 0 && !effectiveProfiles.includes(profileId)) continue;

    const rule = base.profileRules?.[profileId];
    if (rule?.hidden) continue;

    out.push({
      ...base,
      name: ov?.name || base.name,
      category: ov?.category || base.category || "Apps",
      bang: ov?.bang ? ov.bang.replace(/^!/, "").toLowerCase() : base.bang,
      dock: ov?.dock || rule?.dock || base.dock,
      search: ov?.search || rule?.search || base.search,
      weight: typeof ov?.weight === "number" ? ov.weight : typeof rule?.weight === "number" ? rule.weight : base.weight,
      profiles: effectiveProfiles,
    });
  }

  return out.sort((a, b) => (a.weight !== b.weight ? a.weight - b.weight : a.name.localeCompare(b.name)));
}

function effectiveDockLimits(): { maxPinned: number; recentCount: number } {
  return {
    maxPinned: state.prefs.dockMaxPinned > 0 ? state.prefs.dockMaxPinned : state.config.dockMaxPinned || 8,
    recentCount: state.prefs.dockRecentCount >= 0 ? state.prefs.dockRecentCount : state.config.dockRecentCount ?? 3,
  };
}

function fitDockLimits(desiredPinned: number, desiredRecent: number): { maxPinned: number; recentCount: number } {
  const vw = Math.max(320, window.innerWidth || 1280);
  const showLabels = Boolean(state.prefs.dockShowLabels);

  let shellPad = 48;
  let dockChrome = 18;
  let gap = 6;
  let sepWidth = 13;
  let tileWidth = showLabels ? 74 : 54;

  if (vw <= 720) {
    shellPad = vw <= 360 ? 20 : 28;
    dockChrome = 18;
    tileWidth = showLabels ? 68 : 50;
  }
  if (vw <= 410 && !showLabels) {
    gap = 4;
    sepWidth = 9;
    tileWidth = vw <= 360 ? 46 : 48;
  }

  const usable = Math.max(tileWidth, vw - shellPad - dockChrome);
  const step = tileWidth + gap;
  const totalWithoutSep = Math.max(1, Math.floor((usable + gap) / step));
  const sepAllowance = sepWidth + gap * 2;
  const totalWithSep = Math.max(2, Math.floor((usable - sepAllowance + gap) / step));

  if (desiredRecent <= 0) {
    return {
      maxPinned: Math.min(desiredPinned, totalWithoutSep),
      recentCount: 0,
    };
  }

  if (desiredPinned + desiredRecent <= totalWithSep) {
    return { maxPinned: desiredPinned, recentCount: desiredRecent };
  }

  const maxRecentCap = totalWithSep <= 6 ? 2 : 3;
  const recentCount = Math.min(desiredRecent, maxRecentCap, Math.max(1, Math.floor(totalWithSep / 3)));
  const maxPinned = Math.min(desiredPinned, Math.max(1, totalWithSep - recentCount));
  return { maxPinned, recentCount };
}

function computeDock(): { pinned: AppItem[]; recent: AppItem[] } {
  const profApps = appsForProfile(activeProfile().id);
  const desired = effectiveDockLimits();
  const { maxPinned, recentCount } = fitDockLimits(desired.maxPinned, desired.recentCount);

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
      if (!app || pinnedIds.has(app.id) || recent.some((r) => r.id === app.id)) continue;
      recent.push(app);
      if (recent.length >= recentCount) break;
    }
  }

  return { pinned, recent };
}

// --- Core Rendering ---

function renderAll(): void {
  renderClockAndDate();
  renderProfileSwitcher();
  elNotesBtn.classList.toggle("hidden", !state.config.notesEnabled);
  renderCommandPlaceholder();
  void renderWallpaper();
  renderWeatherAndAmbient();
  renderMediaPill();
  renderDock();
  elAuthBtn.classList.toggle("hidden", !(needsAuth && !isExtensionContext()));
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

  if (list.length <= 3) {
    const sw = el("div", "mode-switch");
    sw.setAttribute("role", "tablist");
    sw.setAttribute("aria-label", "Profile");
    for (const prof of list) {
      const btn = el("button", "mode-btn", prof.name);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(prof.id === current.id));
      btn.addEventListener("click", () => selectProfile(prof.id));
      sw.append(btn);
    }
    elProfileSwitcher.append(sw);
    return;
  }

  const trig = el("button", "profile-trigger");
  trig.type = "button";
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
    const menu = el("div", "profile-menu");
    menu.setAttribute("role", "listbox");
    for (const prof of list) {
      const item = el("button", prof.id === current.id ? "profile-menu-item active" : "profile-menu-item");
      item.type = "button";
      item.append(el("span", undefined, prof.name));
      if (prof.id === current.id) item.append(el("span", undefined, "✓"));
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
  if (activeSheet === "apps") openAppsSheetContent();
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

function layoutClockToScene(): void {
  const wall = activeWallpaper();
  const root = document.documentElement;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const isMobile = vw <= 720;

  const natW = elSceneBg.naturalWidth > 0 ? elSceneBg.naturalWidth : 1920;
  const natH = elSceneBg.naturalHeight > 0 ? elSceneBg.naturalHeight : 1080;
  const renH = natH * Math.max(vw / natW, vh / natH);
  const [, posY] = parseFocalPosition(isMobile ? wall.focalMobile : wall.focalDesktop);
  const imgTop = (vh - renH) * posY;

  const anchorY = wall.anchorY && wall.anchorY > 0 ? wall.anchorY : 0.425;
  const capHeightRatio = wall.clockHeight && wall.clockHeight > 0 ? wall.clockHeight : 0.21;
  const userScale = (state.prefs.clockScale || 100) / 100;

  const style: ClockStyle = (state.prefs.clockStyle || "oswald") as ClockStyle;
  const metrics = CLOCK_FONT_METRICS[style] || CLOCK_FONT_METRICS.oswald;

  const rawCapPx = renH * capHeightRatio * userScale;
  const maxCapPx = Math.min(vw * metrics.widthClamp * metrics.capRatio * userScale, vh * 0.29 * userScale);
  const targetCapPx = Math.max(60, Math.min(rawCapPx, maxCapPx));
  const fontPx = targetCapPx / metrics.capRatio;

  const rawBaselinePx = imgTop + anchorY * renH + ((state.prefs.clockOffset || 0) / 100) * vh;
  const minVisualTopPx = isMobile ? 102 : 114;
  const maxVisualTopPx = Math.max(minVisualTopPx, vh - targetCapPx - 205);
  const visualTopPx = Math.max(minVisualTopPx, Math.min(maxVisualTopPx, rawBaselinePx - targetCapPx));
  const cssTopPx = visualTopPx + targetCapPx - fontPx * metrics.baselineRatio;

  root.style.setProperty("--clock-size-px", `${Math.round(fontPx)}px`);
  root.style.setProperty("--clock-top-px", `${Math.round(cssTopPx)}px`);
}

async function renderWallpaper(): Promise<void> {
  const wall = activeWallpaper();
  const isMobile = window.matchMedia("(max-width: 720px)").matches;
  const root = document.documentElement;

  root.style.setProperty("--scene-focal", isMobile ? wall.focalMobile : wall.focalDesktop);
  const effectiveTone: Tone =
    state.prefs.toneOverride === "dark" || state.prefs.toneOverride === "light" ? state.prefs.toneOverride : wall.tone;
  root.dataset.tone = effectiveTone;
  root.dataset.clockDepth = String(state.prefs.clockDepth !== false);
  root.dataset.clockFade = String(state.prefs.clockFade !== false);
  layoutClockToScene();

  const isNight = shouldApplyNightDim();
  root.dataset.night = String(isNight);

  const themeColor = isNight ? "#0b111b" : wall.themeColor;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor);
  saveBootHint(effectiveTone, themeColor, state.prefs.clockStyle || "oswald", state.prefs.clockDepth !== false, state.prefs.clockFade !== false);

  const bgSrc = wall.source === "immich" || wall.source === "folder" ? await resolveProtectedImageUrl(wall.bgUrl) : wall.bgUrl;
  if (bgSrc && elSceneBg.getAttribute("src") !== bgSrc) elSceneBg.src = bgSrc;

  if (wall.fgUrl && state.prefs.clockDepth !== false) {
    elSceneFg.classList.remove("hidden");
    if (elSceneFg.getAttribute("src") !== wall.fgUrl) elSceneFg.src = wall.fgUrl;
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
  if (!state.prefs.clock24h) hours = hours % 12 || 12;
  const hh = state.prefs.clock24h ? String(hours).padStart(2, "0") : String(hours);
  elClock.textContent = `${hh}:${String(now.getMinutes()).padStart(2, "0")}`;
  elClock.dateTime = now.toISOString();

  elDate.textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" }).format(now);
  document.documentElement.dataset.night = String(shouldApplyNightDim());
}

function startClockTicker(): void {
  const schedule = () => {
    window.setTimeout(() => {
      renderClockAndDate();
      renderProfileSwitcher();
      schedule();
    }, 60000 - (Date.now() % 60000) + 50);
  };
  schedule();
}

function renderWeatherAndAmbient(): void {
  const w = state.weather;
  elWeatherSep.classList.toggle("hidden", !w);
  elWeather.classList.toggle("hidden", !w);
  elDateWeatherPill.classList.toggle("has-weather", Boolean(w));
  if (w) {
    elDateWeatherPill.title = "Open forecast";
    elWeather.textContent = `${w.tempC}°C ${w.condition}${w.location ? ` · ${w.location}` : ""}`;
  } else {
    elDateWeatherPill.removeAttribute("title");
  }

  const pills = state.ambientPills || [];
  elAmbientPills.classList.toggle("hidden", pills.length === 0);
  if (pills.length > 0) {
    elAmbientPills.innerHTML = "";
    for (const p of pills) {
      elAmbientPills.append(el("span", p.tone === "warn" ? "ambient-chip warn" : "ambient-chip", p.text));
    }
  }
}

function renderMediaPill(): void {
  const media = state.media;
  if (!media || !media.playing || !media.title || media.title === mediaDismissedTitle) {
    elMediaPill.classList.add("hidden");
    return;
  }
  elMediaText.textContent = [media.title, media.subtitle, media.app].filter(Boolean).join(" · ");
  elMediaPill.classList.remove("hidden");
}

function showDockTooltip(anchor: HTMLElement, app: AppItem): void {
  if (state.prefs.dockShowLabels) return;
  const wrap = elDock.parentElement;
  if (!wrap) return;
  const wrapRect = wrap.getBoundingClientRect();
  const anchorRect = anchor.getBoundingClientRect();
  const rawCenter = anchorRect.left - wrapRect.left + anchorRect.width / 2;

  elDockTooltip.innerHTML = "";
  elDockTooltip.append(el("span", undefined, app.name));
  if (app.bang) elDockTooltip.append(el("span", "dock-tooltip-bang", `!${app.bang}`));
  elDockTooltip.classList.remove("hidden");

  // Clamp tooltip inside dock-wrap while keeping its pointer arrow centered on the icon
  const halfTip = elDockTooltip.offsetWidth / 2;
  const minCenter = halfTip + 4;
  const maxCenter = Math.max(minCenter, wrapRect.width - halfTip - 4);
  const clamped = Math.min(maxCenter, Math.max(minCenter, rawCenter));
  const arrowShift = Math.round(rawCenter - clamped);

  elDockTooltip.style.left = `${Math.round(clamped)}px`;
  elDockTooltip.style.setProperty("--arrow-shift", `${arrowShift}px`);
  requestAnimationFrame(() => elDockTooltip.classList.add("visible"));
}

function hideDockTooltip(): void {
  elDockTooltip.classList.remove("visible");
  elDockTooltip.classList.add("hidden");
}

function renderDock(): void {
  const { pinned, recent } = computeDock();
  const showLabels = Boolean(state.prefs.dockShowLabels);
  elDock.classList.toggle("show-labels", showLabels);
  hideDockTooltip();
  elDock.innerHTML = "";

  const addDockItem = (app: AppItem, isRecent: boolean) => {
    const a = el("a", isRecent ? "dock-item recent" : "dock-item");
    a.href = app.url;
    a.setAttribute("aria-label", app.bang ? `${app.name} (!${app.bang})` : app.name);
    if (showLabels) a.title = app.bang ? `${app.name} (!${app.bang})` : app.name;

    a.addEventListener("pointerenter", (ev) => {
      warmOrigin(app.url);
      if (ev.pointerType === "mouse" || ev.pointerType === "pen") showDockTooltip(a, app);
    });
    a.addEventListener("pointerleave", hideDockTooltip);
    a.addEventListener("focus", () => {
      warmOrigin(app.url);
      showDockTooltip(a, app);
    });
    a.addEventListener("blur", hideDockTooltip);
    a.addEventListener("click", (ev) => {
      hideDockTooltip();
      trackLaunch({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl });
      if (ev.button === 0 && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey) {
        beginNavigation(a);
      }
    });
    a.addEventListener("auxclick", (ev) => {
      if (ev.button === 1) {
        hideDockTooltip();
        trackLaunch({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl });
      }
    });

    const img = el("img", "dock-icon");
    img.alt = "";
    img.loading = "eager";
    applyIconSrc(img, app.iconUrl, app.name);
    a.append(img, el("span", "dock-label", app.name));

    if (app.status === "degraded" || app.status === "down") {
      const dot = el("span", `status-dot ${app.status}`);
      dot.title = app.status === "down" ? "Service down" : "Service degraded";
      a.append(dot);
    }
    elDock.append(a);
  };

  for (const app of pinned) addDockItem(app, false);
  if (pinned.length > 0 && recent.length > 0) {
    const sep = el("span", "dock-sep");
    sep.setAttribute("aria-hidden", "true");
    elDock.append(sep);
  }
  for (const app of recent) addDockItem(app, true);
}

function trackLaunch(info: { url: string; appId?: string; title?: string; iconUrl?: string }): void {
  let appId = info.appId;
  if (!appId) {
    const canon = canonicalUrl(info.url);
    const host = hostOfUrl(info.url);
    const hit = appsForProfile(activeProfile().id).find((a) => canonicalUrl(a.url) === canon || (host && hostOfUrl(a.url) === host));
    if (hit) appId = hit.id;
  }
  historyEntries = recordVisit(historyEntries, { ...info, appId });
  renderDock();
}

const warmedOrigins = new Set<string>();
let navClearTimer: number | null = null;
let launchingEl: HTMLElement | null = null;

function warmOrigin(rawUrl: string): void {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    if (warmedOrigins.has(u.origin)) return;
    if (warmedOrigins.size >= 10) return;
    warmedOrigins.add(u.origin);
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = u.origin;
    document.head.append(link);
  } catch {
    // Ignore invalid URLs
  }
}

function beginNavigation(triggerEl?: HTMLElement): void {
  clearNavigation();
  elNavProgress.classList.remove("active");
  void elNavProgress.offsetWidth;
  elNavProgress.classList.add("active");
  if (triggerEl) {
    launchingEl = triggerEl;
    triggerEl.classList.add("launching");
  } else {
    elCmdForm.classList.add("loading");
    elCmdPrefix.classList.add("spinning");
  }
  navClearTimer = window.setTimeout(clearNavigation, 12000);
}

function clearNavigation(): void {
  if (navClearTimer !== null) {
    window.clearTimeout(navClearTimer);
    navClearTimer = null;
  }
  elNavProgress.classList.remove("active");
  elCmdForm.classList.remove("loading");
  elCmdPrefix.classList.remove("spinning");
  if (launchingEl) {
    launchingEl.classList.remove("launching");
    launchingEl = null;
  }
}

function isDesktopPointer(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: fine)").matches;
}

function focusCommandInput(force = false): void {
  if (activeSheet) return;
  if (!force && !isDesktopPointer()) return;
  const active = document.activeElement;
  if (
    active &&
    active !== document.body &&
    active !== document.documentElement &&
    active !== elCmdInput &&
    /^(input|textarea|select)$/i.test(active.tagName)
  ) {
    return;
  }
  elCmdInput.focus({ preventScroll: true });
}

function openDestination(info: { url: string; appId?: string; title?: string; iconUrl?: string }): void {
  trackLaunch(info);
  beginNavigation();
  window.location.href = info.url;
}

function navigateSearch(url: string): void {
  beginNavigation();
  window.location.href = url;
}

// --- Background Sync & Preferences ---

async function hydrateBrowserHistory(force = false): Promise<{ collected: number; syncedRemote: number | null }> {
  const res = await syncBrowserHistory(state.apps || [], historyEntries, force);
  if (res.collected > 0) {
    historyEntries = res.merged;
    renderDock();
  }
  return { collected: res.collected, syncedRemote: res.syncedRemote };
}

async function clearRememberedHistory(): Promise<boolean> {
  clearLocalHistory();
  historyEntries = [];
  state.history = [];
  saveCachedState(state);
  renderDock();
  return clearHistoryRemote();
}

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
    elAuthBtn.classList.toggle("hidden", isExtensionContext());
    return;
  }
  if (res.status === "ok" && res.state) {
    needsAuth = false;
    const keepLocalPrefs = isPrefsDirty() && (state.prefs.updatedAt || "") > (res.state.prefs?.updatedAt || "");
    state = { ...res.state, prefs: keepLocalPrefs ? state.prefs : res.state.prefs };
    historyEntries = mergeHistory(historyEntries, state.history || []);
    saveLocalHistory(historyEntries);
    saveCachedState(state);
    renderAll();
    void hydrateBrowserHistory(false);
    if (activeSheet === "apps") openAppsSheetContent();
    if (activeSheet === "weather" && state.weather) renderWeatherSheet(elSheetTitle, elSheetBody, state.weather);
  }
}

function updatePrefs(patch: Partial<Prefs>): void {
  state.prefs = { ...state.prefs, ...patch, updatedAt: new Date().toISOString() };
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
  if (next === "help") renderHelpPopover();
}

function renderHelpPopover(): void {
  const rows: Array<[string, string]> = [
    ["!g, !y, !gh", "Search directly with bangs"],
    ["site.com", "Open any URL directly"],
    ["!app", "Open or search a discovered app"],
  ];
  if (state.config.aiEnabled) {
    rows.push(["? question", "Ask AI with web and app context"], ["Cmd+Enter", "Ask AI for current query"]);
  }
  if (state.config.bookmarksEnabled) rows.push(["!save url", "Save a link to bookmarks"]);
  if (state.config.actionsEnabled) rows.push(["> scene", "Trigger a Home Assistant scene"]);
  for (const cmd of (state.commands || []).slice(0, 3)) rows.push([cmd.trigger, cmd.name]);
  rows.push(["Esc", "Dismiss popovers and clear"]);

  elHelpPopover.innerHTML = "";
  const grid = el("div", "help-grid");
  for (const [k, desc] of rows) {
    const row = el("div", "help-row");
    row.append(el("span", "help-key", k), el("span", undefined, desc));
    grid.append(row);
  }
  elHelpPopover.append(el("h3", "help-title", "Command bar shortcuts"), grid);
}

// --- Inline Bang / Command Chip ---

function resetCommandInput(): void {
  elCmdInput.value = "";
  setActiveChip(null);
  updateCommandUI();
}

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

  const promote = (chip: ActiveChip, rest: string): true => {
    elCmdInput.value = rest;
    setActiveChip(chip);
    return true;
  };

  if (raw.startsWith("?") && raw.length > 1) {
    return promote({ kind: "ai" }, raw.slice(1).replace(/^\s+/, ""));
  }

  const saveMatch = state.config.bookmarksEnabled ? raw.match(/^!save\s+(.*)$/i) : null;
  if (saveMatch) return promote({ kind: "save" }, saveMatch[1]);

  const cmdMatch = raw.match(/^([!>][a-z0-9_-]+)\s+(.*)$/i);
  if (cmdMatch) {
    const cmd = (state.commands || []).find((c) => c.trigger.toLowerCase() === cmdMatch[1].toLowerCase());
    if (cmd) return promote({ kind: "command", cmd }, cmdMatch[2]);
  }

  if (state.config.actionsEnabled && raw.startsWith(">") && raw.length > 1) {
    const lowerRaw = raw.toLowerCase();
    const matchesCustomTrigger = (state.commands || []).some(
      (c) => c.trigger.startsWith(">") && c.trigger.toLowerCase().startsWith(lowerRaw)
    );
    if (!matchesCustomTrigger) {
      return promote({ kind: "scene" }, raw.slice(1).replace(/^\s+/, ""));
    }
  }

  const leadBang = extractLeadingBang(raw, state.bangs || []);
  if (leadBang) return promote({ kind: "bang", bang: leadBang.bang }, leadBang.rest);

  return false;
}

// --- Unified Omnibox Suggestions ---

function updateCommandUI(): void {
  if (commandPopover === "ai" || commandPopover === "help") setCommandPopover("none");

  maybePromotePrefixToChip();
  const trimmed = elCmdInput.value.trim();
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

  if (trimmed.startsWith("!")) {
    renderBangDirectory(trimmed);
    return;
  }
  if (trimmed.startsWith(">") && state.config.actionsEnabled) {
    elCmdHint.textContent = "Scene";
    elCmdHint.classList.remove("hidden");
    currentSuggestions = filterScenes(trimmed.slice(1).trim(), state.scenes || []).map((s) => ({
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

  type RankedHit = { score: number; suggestion: Suggestion; canon: string };
  const hits: RankedHit[] = [
    ...filterApps(trimmed, profApps).map(({ app, score }) => ({
      score: score + 10,
      canon: canonicalUrl(app.url),
      suggestion: {
        title: app.name,
        subtitle: app.description || app.category,
        badge: app.bang ? `!${app.bang}` : app.category,
        iconUrl: app.iconUrl,
        run: () => openDestination({ url: app.url, appId: app.id, title: app.name, iconUrl: app.iconUrl }),
      },
    })),
    ...rankHistory(trimmed, historyEntries).map(({ entry, score }) => ({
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
    })),
  ];

  hits.sort((a, b) => b.score - a.score);
  for (const h of hits) {
    if (seenUrls.has(h.canon)) continue;
    seenUrls.add(h.canon);
    suggestions.push(h.suggestion);
    if (suggestions.length >= 6) break;
  }

  suggestions.push({
    title: `Search for "${trimmed}"`,
    subtitle: hostOfUrl(state.config.searchUrl),
    badge: "Search",
    glyph: "⌕",
    run: () => {
      navigateSearch(buildSearchURL(state.config.searchUrl, trimmed));
    },
  });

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

function renderBangDirectory(trimmed: string): void {
  const spaceIdx = trimmed.search(/\s/);
  const hasSpace = spaceIdx !== -1;
  const partial = (hasSpace ? trimmed.slice(1, spaceIdx) : trimmed.slice(1)).toLowerCase();
  const afterText = hasSpace ? trimmed.slice(spaceIdx + 1).trim() : "";

  const items: Suggestion[] = [];
  const activateChip = (chip: ActiveChip) => {
    elCmdInput.value = afterText;
    setActiveChip(chip);
    elCmdInput.focus();
    updateCommandUI();
  };

  if (state.config.bookmarksEnabled && (!partial || "save".startsWith(partial))) {
    items.push({
      title: "Save Bookmark",
      subtitle: "Save a link to your bookmarks",
      badge: "!save",
      glyph: "+",
      run: () => activateChip({ kind: "save" }),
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
        run: () => activateChip({ kind: "command", cmd }),
      });
    }
  }
  for (const b of state.bangs || []) {
    const aliasHit = (b.aliases || []).some((al) => al.toLowerCase().startsWith(partial));
    if (!partial || b.trigger.startsWith(partial) || aliasHit || b.name.toLowerCase().includes(partial)) {
      const searchable = isSearchableBang(b);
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
            openDestination({ url: buildBangURL(b, ""), appId: b.appId, title: b.name, iconUrl: b.iconUrl });
            return;
          }
          activateChip({ kind: "bang", bang: b });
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
          openDestination({ url: buildBangURL(exactOpen, ""), appId: exactOpen.appId, title: exactOpen.name, iconUrl: exactOpen.iconUrl }),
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
        navigateSearch(buildSearchURL(state.config.searchUrl, trimmed));
      },
    });
  } else {
    elCmdHint.textContent = "Bang";
  }

  elCmdHint.classList.remove("hidden");
  currentSuggestions = items;
  renderSuggestions();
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
  const active = currentSuggestions[selectedSuggestionIndex];
  if (active?.faviconForUrl) warmOrigin(active.faviconForUrl);
  setCommandPopover("suggestions");
  elCmdPanel.innerHTML = "";
  const allApps = state.apps || [];

  currentSuggestions.forEach((item, idx) => {
    const classes = ["suggestion-row"];
    if (idx === selectedSuggestionIndex) classes.push("active");
    if (item.secondary) classes.push("secondary");
    const btn = el("button", classes.join(" "));
    btn.type = "button";
    btn.setAttribute("role", "option");

    const resolvedIcon = item.iconUrl || (item.faviconForUrl ? faviconUrlFor(item.faviconForUrl, allApps) : "");
    if (resolvedIcon) {
      const img = el("img", "suggestion-icon");
      img.alt = "";
      applyIconSrc(img, resolvedIcon, item.title);
      btn.append(img);
    } else if (item.glyph) {
      btn.append(el("span", "suggestion-glyph", item.glyph));
    }

    const main = el("span", "suggestion-main");
    main.append(el("span", "suggestion-title", item.title));
    if (item.subtitle) main.append(el("span", "suggestion-sub", item.subtitle));
    btn.append(main);

    if (item.badge) {
      btn.append(el("span", item.badgeSearchable ? "suggestion-badge searchable" : "suggestion-badge", item.badge));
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
      openDestination({
        url: buildBangURL(activeChip.bang, trimmed),
        appId: activeChip.bang.appId,
        title: trimmed ? `${activeChip.bang.name}: ${trimmed}` : activeChip.bang.name,
        iconUrl: activeChip.bang.iconUrl,
      });
      return;
    }
    if (activeChip.kind === "ai" && trimmed) void runAIAsk(trimmed);
    else if (activeChip.kind === "save") {
      const d = parseDirectURL(trimmed);
      if (d) await runBookmarkSave(d.url);
    } else if (activeChip.kind === "scene") {
      currentSuggestions[selectedSuggestionIndex]?.run();
    } else if (activeChip.kind === "command") {
      await runCustomCommand(activeChip.cmd, trimmed);
    }
    return;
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
    currentSuggestions[selectedSuggestionIndex]?.run();
    return;
  }

  const direct = parseDirectURL(trimmed);
  if (direct) {
    openDestination({ url: direct.url, title: direct.display });
    return;
  }
  navigateSearch(buildSearchURL(state.config.searchUrl, trimmed));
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
      renderAISources,
      aiAbort.signal
    );
    if (!full.trim()) elLLMBody.textContent = "No answer returned.";
  } catch (err) {
    if ((err as Error).name !== "AbortError") elLLMBody.textContent = "Assistant is unavailable right now.";
  }
}

function renderAISources(sources: AISource[]): void {
  elLLMSources.classList.toggle("hidden", !sources || sources.length === 0);
  if (!sources || sources.length === 0) return;
  elLLMSources.innerHTML = "";
  for (const s of sources) {
    const a = el("a", "llm-source-chip");
    a.href = s.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.title = s.title;
    const img = el("img", "llm-source-icon");
    img.alt = "";
    applyIconSrc(img, faviconUrlFor(s.url, state.apps || []), s.host || s.title);
    a.append(img, el("span", undefined, s.host || s.title));
    elLLMSources.append(a);
  }
}

function renderFormattedAnswer(container: HTMLElement, text: string): void {
  container.innerHTML = "";
  for (const part of text.split(/(`[^`]+`)/g)) {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      container.append(el("code", undefined, part.slice(1, -1)));
    } else {
      container.append(document.createTextNode(part));
    }
  }
}

async function runBookmarkSave(url: string): Promise<void> {
  if (await saveBookmarkUrl(url)) {
    resetCommandInput();
    showToast("Saved bookmark");
  } else {
    showToast("Could not save link");
  }
}

async function runScene(scene: SceneItem): Promise<void> {
  if (await triggerScene(scene.id)) {
    resetCommandInput();
    showToast(`Activated ${scene.name}`);
  } else {
    showToast("Could not run scene");
  }
}

async function runCustomCommand(cmd: CommandMeta, query: string): Promise<void> {
  const res = await executeCustomCommand(cmd.id, query);
  if (res.ok) {
    resetCommandInput();
    showToast(res.toast || cmd.toast || `${cmd.name} done`);
  } else {
    showToast(`Could not run ${cmd.name}`);
  }
}

// --- Sheet Orchestration ---

function openAppsSheetContent(): void {
  const prof = activeProfile();
  renderAppsSheet({
    titleEl: elSheetTitle,
    headerActionsEl: elSheetHeaderActions,
    bodyEl: elSheetBody,
    sheetState: appsSheetState,
    profile: prof,
    profileCount: availableProfiles().length,
    apps: appsForProfile(prof.id),
    onTrackLaunch: trackLaunch,
    onNavigateStart: beginNavigation,
    onWarmOrigin: warmOrigin,
    onSetOverride: (appId, patch) => {
      const prev = state.prefs.appOverrides?.[appId] || {};
      updatePrefs({ appOverrides: { ...(state.prefs.appOverrides || {}), [appId]: { ...prev, ...patch } } });
      renderDock();
    },
    onResetOverride: (appId) => {
      const next = { ...(state.prefs.appOverrides || {}) };
      delete next[appId];
      updatePrefs({ appOverrides: next });
      renderDock();
    },
    onRerender: openAppsSheetContent,
  });
}

function openSettingsSheetContent(): void {
  void renderSettingsSheet({
    titleEl: elSheetTitle,
    headerActionsEl: elSheetHeaderActions,
    bodyEl: elSheetBody,
    activeTab: settingsTab,
    setActiveTab: (tab) => {
      settingsTab = tab;
    },
    state,
    wallpapers: allWallpapers(),
    profiles: availableProfiles(),
    getDockLimits: effectiveDockLimits,
    getHistoryCount: () => historyEntries.length,
    syncBrowserHistoryNow: () => hydrateBrowserHistory(true),
    clearRememberedHistory,
    setLocalWallpapers: (walls) => {
      localWallpapers = walls;
    },
    setSessionProfile: (id) => {
      sessionProfile = id;
    },
    updatePrefs,
    renderWallpaper,
    layoutClockToScene,
    renderClockAndDate,
    renderProfileSwitcher,
    renderDock,
    syncFromServer,
    showToast,
  });
}

function openSheet(kind: "apps" | "notes" | "settings" | "weather"): void {
  if ((kind === "notes" && !state.config.notesEnabled) || (kind === "weather" && !state.weather)) return;
  setCommandPopover("none");
  profileMenuOpen = false;
  renderProfileSwitcher();

  activeSheet = kind;
  elSheetHeaderActions.innerHTML = "";
  elSheet.classList.toggle("sheet-settings", kind === "settings");
  elSheetBackdrop.classList.remove("hidden");
  elSheet.classList.remove("hidden");

  if (kind === "apps") openAppsSheetContent();
  else if (kind === "notes") renderNotesSheet({ titleEl: elSheetTitle, bodyEl: elSheetBody, provider: state.config.notesProvider, showToast, closeSheet });
  else if (kind === "weather" && state.weather) renderWeatherSheet(elSheetTitle, elSheetBody, state.weather);
  else if (kind === "settings") {
    if (isExtensionContext() && !loadExtensionConfig().serverUrl) settingsTab = "sync";
    openSettingsSheetContent();
  }
}

function closeSheet(): void {
  activeSheet = null;
  appsSheetState.editMode = false;
  appsSheetState.filterQuery = "";
  appsSheetState.editingAppId = null;
  elSheet.classList.remove("sheet-settings");
  elSheetBackdrop.classList.add("hidden");
  elSheet.classList.add("hidden");
  elSheetHeaderActions.innerHTML = "";
  elSheetBody.innerHTML = "";
  focusCommandInput();
}

function showToast(msg: string): void {
  elToast.textContent = msg;
  elToast.classList.remove("hidden");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => elToast.classList.add("hidden"), 2800);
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
  elLLMClose.addEventListener("click", () => setCommandPopover("none"));

  elHelpBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setCommandPopover(commandPopover === "help" ? "none" : "help");
  });
  elActiveChipClear.addEventListener("click", () => {
    setActiveChip(null);
    elCmdInput.focus();
    updateCommandUI();
  });
  elMediaDismiss.addEventListener("click", () => {
    if (state.media?.title) mediaDismissedTitle = state.media.title;
    elMediaPill.classList.add("hidden");
  });

  document.addEventListener("mousedown", (e) => {
    const target = e.target as Node;
    if (profileMenuOpen && !elProfileSwitcher.contains(target)) {
      profileMenuOpen = false;
      renderProfileSwitcher();
    }
    if (commandPopover !== "none" && !elCmdZone.contains(target)) setCommandPopover("none");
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
      elCmdInput.blur();
      resetCommandInput();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      clearNavigation();
      if (activeSheet) closeSheet();
      else if (profileMenuOpen) {
        profileMenuOpen = false;
        renderProfileSwitcher();
      } else if (commandPopover !== "none") {
        setCommandPopover("none");
      }
      return;
    }
    if (activeSheet || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (e.key.length === 1) elCmdInput.focus({ preventScroll: true });
  });

  // Global paste into command bar when no sheet or other input is focused
  document.addEventListener("paste", (e) => {
    if (activeSheet) return;
    const tag = (document.activeElement?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    const pasted = e.clipboardData?.getData("text");
    if (!pasted) return;
    e.preventDefault();
    elCmdInput.focus({ preventScroll: true });
    elCmdInput.value = pasted.trim();
    updateCommandUI();
  });

  // Block iOS Safari pinch-zoom gestures on the locked canvas
  document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
  document.addEventListener("gesturechange", (e) => e.preventDefault(), { passive: false });
  document.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false }
  );

  let resizeRaf: number | null = null;
  let lastViewportWidth = window.innerWidth;
  window.addEventListener("online", () => void syncFromServer());
  window.addEventListener("resize", () => {
    if (resizeRaf !== null) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = null;
      if (window.innerWidth !== lastViewportWidth) {
        lastViewportWidth = window.innerWidth;
        renderDock();
      }
      void renderWallpaper();
    });
  });
  window.addEventListener("focus", () => focusCommandInput());
  window.addEventListener("pageshow", () => {
    clearNavigation();
    focusCommandInput();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      clearNavigation();
      renderClockAndDate();
      focusCommandInput();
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
  } else if (ask) {
    setActiveChip({ kind: "ai" });
    elCmdInput.value = ask;
    void runAIAsk(ask, true);
  } else if (notice) {
    showToast(notice);
  } else if (saved === "1") {
    showToast("Saved bookmark");
  } else if (saveError === "1") {
    showToast("Could not complete action");
  }
}
