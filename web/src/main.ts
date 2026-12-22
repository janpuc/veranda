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
  fetchState,
  listTokens,
  logout,
  matchLLMIntent,
  pushPrefs,
  resolveApiUrl,
  resolveProtectedImageUrl,
  saveKarakeepUrl,
  searchKarakeep,
  streamLLMAsk,
  triggerHAScene,
} from "./api";
import { buildSearchURL, filterApps, filterScenes, isDirectURL, parseBang } from "./commands";
import { BUNDLED_WALLPAPERS } from "./defaults";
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
import type { AppItem, ClockStyle, Mode, Prefs, SceneItem, VerandaState, WallpaperItem } from "./types";

// --- State ---
let state: VerandaState = loadCachedState();
let localWallpapers: WallpaperItem[] = [];
let activeSheet: "apps" | "notes" | "settings" | null = null;
let selectedSuggestionIndex = 0;
let mediaDismissedTitle = "";
let llmAbort: AbortController | null = null;
let prefsSyncTimer: number | null = null;
let karakeepSearchTimer: number | null = null;
let toastTimer: number | null = null;
let loginUrl = "/auth/login";
let needsAuth = false;

interface Suggestion {
  title: string;
  subtitle?: string;
  badge?: string;
  iconUrl?: string;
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
const elBrief = document.getElementById("ambient-brief") as HTMLElement;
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

// --- Background Hydration (Never Blocks First Paint) ---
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

// --- Rendering ---

function renderAll(): void {
  renderClockAndDate();
  renderModeButtons();
  void renderWallpaper();
  renderWeatherAndBrief();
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
  document.documentElement.style.setProperty("--scene-focal", isMobile ? wall.focalMobile : wall.focalDesktop);
  document.documentElement.dataset.tone = wall.tone;

  const isNight = shouldApplyNightDim();
  document.documentElement.dataset.night = isNight ? "true" : "false";

  const themeColor = isNight ? "#0b111b" : wall.themeColor;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", themeColor);
  saveBootHint(wall.tone, themeColor, state.prefs.clockStyle);

  const bgSrc = wall.source === "immich" ? await resolveProtectedImageUrl(wall.bgUrl) : wall.bgUrl;
  if (bgSrc && elSceneBg.getAttribute("src") !== bgSrc) {
    elSceneBg.src = bgSrc;
  }

  if (wall.fgUrl) {
    elSceneFg.classList.remove("hidden");
    if (elSceneFg.getAttribute("src") !== wall.fgUrl) {
      elSceneFg.src = wall.fgUrl;
    }
  } else {
    elSceneFg.classList.add("hidden");
    elSceneFg.removeAttribute("src");
  }

  // Quietly pre-cache next Immich photo in browser CacheStorage if available
  if (!isExtensionContext() && "caches" in window && wall.source === "immich") {
    const immichList = allWallpapers().filter((w) => w.source === "immich");
    const idx = immichList.findIndex((w) => w.id === wall.id);
    const next = immichList[(idx + 1) % immichList.length];
    if (next && next.bgUrl) {
      void fetch(next.bgUrl).catch(() => {});
    }
  }
}

function shouldApplyNightDim(): boolean {
  if (!state.prefs.autoNightDim) return false;
  const hour = new Date().getHours();
  const start = state.config.nightStartHour ?? 22;
  const end = state.config.nightEndHour ?? 6;
  if (start > end) {
    return hour >= start || hour < end;
  }
  return hour >= start && hour < end;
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

  const isNight = shouldApplyNightDim();
  document.documentElement.dataset.night = isNight ? "true" : "false";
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

function renderWeatherAndBrief(): void {
  if (state.weather) {
    elWeatherSep.classList.remove("hidden");
    elWeather.classList.remove("hidden");
    const loc = state.weather.location ? ` · ${state.weather.location}` : "";
    elWeather.textContent = `${state.weather.tempC}°C ${state.weather.condition}${loc}`;
  } else {
    elWeatherSep.classList.add("hidden");
    elWeather.classList.add("hidden");
  }

  if (state.ambientBrief?.text) {
    elBrief.textContent = state.ambientBrief.text;
    elBrief.classList.remove("hidden");
  } else {
    elBrief.classList.add("hidden");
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
  if (needsAuth && !isExtensionContext()) {
    elAuthBtn.classList.remove("hidden");
  } else {
    elAuthBtn.classList.add("hidden");
  }
}

function visibleAppsForMode(mode: Mode): AppItem[] {
  const hidden = new Set(state.prefs.hiddenIds || []);
  return (state.apps || []).filter((a) => {
    if (hidden.has(a.id)) return false;
    if (!a.modes || a.modes.length === 0) return true;
    return a.modes.includes(mode);
  });
}

function dockApps(): AppItem[] {
  const apps = visibleAppsForMode(state.prefs.mode);
  const pinned = state.prefs.pinnedIds || [];
  if (pinned.length > 0) {
    const byId = new Map(apps.map((a) => [a.id, a]));
    const ordered = pinned.map((id) => byId.get(id)).filter((a): a is AppItem => Boolean(a));
    if (ordered.length > 0) return ordered;
  }
  const flagged = apps.filter((a) => a.dock);
  return flagged.length > 0 ? flagged.slice(0, 10) : apps.slice(0, 8);
}

function renderDock(): void {
  const items = dockApps();
  elDock.innerHTML = "";
  for (const app of items) {
    const a = document.createElement("a");
    a.className = "dock-item";
    a.href = app.url;
    a.title = app.bang ? `${app.name} (!${app.bang})` : app.name;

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
  }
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
  }, 450);
}

// --- Unified Command Bar ---

function updateCommandUI(): void {
  const raw = elCmdInput.value;
  const trimmed = raw.trim();
  selectedSuggestionIndex = 0;

  if (!trimmed) {
    elCmdHint.classList.add("hidden");
    elCmdPanel.classList.add("hidden");
    currentSuggestions = [];
    setPrefixSearchIcon();
    return;
  }

  // LLM ask mode: ? query
  if (trimmed.startsWith("?")) {
    elCmdPrefix.textContent = "?";
    elCmdHint.textContent = state.config.llmEnabled ? "Ask AI" : "LLM off";
    elCmdHint.classList.remove("hidden");
    elCmdPanel.classList.add("hidden");
    currentSuggestions = [];
    return;
  }

  // HA scene mode: > scene
  if (trimmed.startsWith(">")) {
    elCmdPrefix.textContent = ">";
    elCmdHint.textContent = "Scene";
    elCmdHint.classList.remove("hidden");
    const q = trimmed.slice(1).trim();
    const matches = filterScenes(q, state.scenes || []);
    currentSuggestions = matches.map((s) => ({
      title: s.name,
      subtitle: s.id,
      badge: "Run",
      run: () => void runHAScene(s),
    }));
    renderSuggestions();
    return;
  }

  // Direct URL paste or !save <url> for Karakeep
  if (trimmed.toLowerCase().startsWith("!save ") || isDirectURL(trimmed)) {
    const urlToSave = trimmed.toLowerCase().startsWith("!save ") ? trimmed.slice(6).trim() : trimmed;
    setPrefixSearchIcon();
    elCmdHint.textContent = state.config.karakeepEnabled ? "Save or Open" : "Open URL";
    elCmdHint.classList.remove("hidden");
    const items: Suggestion[] = [];
    if (state.config.karakeepEnabled && isDirectURL(urlToSave)) {
      items.push({
        title: "Save to Karakeep",
        subtitle: urlToSave,
        badge: "!save",
        run: () => void runKarakeepSave(urlToSave),
      });
    }
    if (isDirectURL(urlToSave)) {
      items.push({
        title: "Open link",
        subtitle: urlToSave,
        badge: "Enter",
        run: () => {
          window.location.href = urlToSave;
        },
      });
    }
    currentSuggestions = items;
    renderSuggestions();
    return;
  }

  // Client-side !bang
  if (trimmed.startsWith("!")) {
    elCmdPrefix.textContent = "!";
    const parsed = parseBang(trimmed, state.bangs || []);
    if (parsed) {
      elCmdHint.textContent = parsed.bang.name;
      elCmdHint.classList.remove("hidden");
      currentSuggestions = [
        {
          title: parsed.query ? `${parsed.bang.name}: ${parsed.query}` : `Open ${parsed.bang.name}`,
          subtitle: parsed.targetUrl,
          badge: `!${parsed.bang.trigger}`,
          run: () => {
            window.location.href = parsed.targetUrl;
          },
        },
      ];
    } else {
      const partial = trimmed.slice(1).toLowerCase();
      elCmdHint.textContent = "Bang";
      elCmdHint.classList.remove("hidden");
      currentSuggestions = (state.bangs || [])
        .filter((b) => b.trigger.startsWith(partial) || b.name.toLowerCase().includes(partial))
        .slice(0, 6)
        .map((b) => ({
          title: b.name,
          subtitle: b.urlTemplate,
          badge: `!${b.trigger}`,
          run: () => {
            elCmdInput.value = `!${b.trigger} `;
            elCmdInput.focus();
            updateCommandUI();
          },
        }));
    }
    renderSuggestions();
    return;
  }

  // Standard fuzzy app search + optional Karakeep / LLM fallback
  setPrefixSearchIcon();
  elCmdHint.classList.add("hidden");
  const matchedApps = filterApps(trimmed, visibleAppsForMode(state.prefs.mode));
  const suggestions: Suggestion[] = matchedApps.map((app) => ({
    title: app.name,
    subtitle: app.description || app.group,
    badge: app.bang ? `!${app.bang}` : app.group,
    iconUrl: app.iconUrl,
    run: () => {
      window.location.href = app.url;
    },
  }));

  if (matchedApps.length === 0 && state.config.llmEnabled && trimmed.length >= 3) {
    suggestions.push({
      title: `Find app or scene for "${trimmed}"`,
      subtitle: "Smart match",
      badge: "AI",
      run: () => void runLLMMatch(trimmed),
    });
  }

  suggestions.push({
    title: `Search for "${trimmed}"`,
    subtitle: hostFromUrl(state.config.searchUrl),
    badge: "Search",
    run: () => {
      window.location.href = buildSearchURL(state.config.searchUrl, trimmed);
    },
  });

  currentSuggestions = suggestions;
  renderSuggestions();

  // Optional async Karakeep bookmark search when enabled
  if (state.config.karakeepEnabled && trimmed.length >= 3) {
    if (karakeepSearchTimer !== null) window.clearTimeout(karakeepSearchTimer);
    karakeepSearchTimer = window.setTimeout(async () => {
      if (elCmdInput.value.trim() !== trimmed) return;
      const bookmarks = await searchKarakeep(trimmed);
      if (elCmdInput.value.trim() !== trimmed || bookmarks.length === 0) return;
      const bmItems: Suggestion[] = bookmarks.slice(0, 3).map((bm) => ({
        title: bm.title,
        subtitle: bm.url,
        badge: "Bookmark",
        run: () => {
          window.location.href = bm.url;
        },
      }));
      currentSuggestions = [...suggestions.slice(0, -1), ...bmItems, suggestions[suggestions.length - 1]];
      renderSuggestions();
    }, 280);
  }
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
    btn.className = idx === selectedSuggestionIndex ? "suggestion-row active" : "suggestion-row";
    btn.setAttribute("role", "option");

    if (item.iconUrl) {
      const img = document.createElement("img");
      img.className = "suggestion-icon";
      img.alt = "";
      applyIconSrc(img, item.iconUrl);
      btn.append(img);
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

function setPrefixSearchIcon(): void {
  elCmdPrefix.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
}

async function handleCommandSubmit(e: Event): Promise<void> {
  e.preventDefault();
  const trimmed = elCmdInput.value.trim();
  if (!trimmed) return;

  if (trimmed.startsWith("?")) {
    const q = trimmed.slice(1).trim();
    if (q) void runLLMAsk(q);
    return;
  }

  if (trimmed.startsWith(">")) {
    if (currentSuggestions.length > 0) {
      currentSuggestions[selectedSuggestionIndex]?.run();
    }
    return;
  }

  if (trimmed.toLowerCase().startsWith("!save ")) {
    const urlToSave = trimmed.slice(6).trim();
    if (isDirectURL(urlToSave)) {
      await runKarakeepSave(urlToSave);
      return;
    }
  }

  const bang = parseBang(trimmed, state.bangs || []);
  if (bang) {
    window.location.href = bang.targetUrl;
    return;
  }

  if (isDirectURL(trimmed)) {
    window.location.href = trimmed;
    return;
  }

  if (currentSuggestions.length > 0) {
    const picked = currentSuggestions[selectedSuggestionIndex];
    if (picked) {
      picked.run();
      return;
    }
  }

  window.location.href = buildSearchURL(state.config.searchUrl, trimmed);
}

async function runLLMAsk(query: string, forceRequest = false): Promise<void> {
  if (!forceRequest && !state.config.llmEnabled) {
    showToast("LLM is not configured on the server");
    return;
  }
  if (llmAbort) llmAbort.abort();
  llmAbort = new AbortController();

  elCmdPanel.classList.add("hidden");
  elLLMCard.classList.remove("hidden");
  elLLMTitle.textContent = query;
  elLLMBody.textContent = "";

  try {
    let full = "";
    await streamLLMAsk(
      query,
      (delta) => {
        full += delta;
        elLLMBody.textContent = full;
      },
      llmAbort.signal
    );
    if (!full.trim()) {
      elLLMBody.textContent = "No answer returned.";
    }
  } catch (err) {
    if ((err as Error).name !== "AbortError") {
      elLLMBody.textContent = "Could not reach the assistant right now.";
    }
  }
}

async function runLLMMatch(query: string): Promise<void> {
  showToast("Matching request");
  const res = await matchLLMIntent(query);
  if (res.kind === "app" && res.id) {
    const app = state.apps.find((a) => a.id === res.id);
    if (app) {
      window.location.href = app.url;
      return;
    }
  }
  if (res.kind === "scene" && res.id) {
    const scene = state.scenes.find((s) => s.id === res.id);
    if (scene) {
      await runHAScene(scene);
      return;
    }
  }
  showToast("No matching app or scene found");
}

async function runKarakeepSave(url: string): Promise<void> {
  const ok = await saveKarakeepUrl(url);
  if (ok) {
    elCmdInput.value = "";
    updateCommandUI();
    showToast("Saved to Karakeep");
  } else {
    showToast("Could not save link");
  }
}

async function runHAScene(scene: SceneItem): Promise<void> {
  const ok = await triggerHAScene(scene.id);
  if (ok) {
    elCmdInput.value = "";
    updateCommandUI();
    showToast(`Activated ${scene.name}`);
  } else {
    showToast("Could not run scene");
  }
}

// --- Sheets (All Apps, Scratchpad, Settings) ---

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
  elSheetBackdrop.classList.add("hidden");
  elSheet.classList.add("hidden");
  elSheetBody.innerHTML = "";
}

function renderAppsSheet(): void {
  elSheetTitle.textContent = `All apps (${state.prefs.mode === "work" ? "Work" : "Chill"})`;
  elSheetBody.innerHTML = "";

  const apps = visibleAppsForMode(state.prefs.mode);
  if (apps.length === 0) {
    const p = document.createElement("p");
    p.style.color = "var(--text-secondary)";
    p.textContent = "No services discovered yet. Add HTTPRoute or Ingress resources in Kubernetes to populate this grid.";
    elSheetBody.append(p);
    return;
  }

  const pinnedSet = new Set(state.prefs.pinnedIds.length > 0 ? state.prefs.pinnedIds : dockApps().map((a) => a.id));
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
      const card = document.createElement("a");
      card.className = "app-card";
      card.href = app.url;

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
      meta.textContent = app.bang ? `!${app.bang}` : app.description || "";
      info.append(name, meta);

      const pin = document.createElement("button");
      pin.type = "button";
      const isPinned = pinnedSet.has(app.id);
      pin.className = isPinned ? "pin-btn pinned" : "pin-btn";
      pin.title = isPinned ? "Unpin from dock" : "Pin to dock";
      pin.textContent = isPinned ? "★" : "☆";
      pin.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        togglePinApp(app.id);
        renderAppsSheet();
      });

      card.append(img, info, pin);
      if (app.status === "degraded" || app.status === "down") {
        const dot = document.createElement("span");
        dot.className = `status-dot ${app.status}`;
        card.append(dot);
      }
      grid.append(card);
    }

    section.append(h, grid);
    elSheetBody.append(section);
  }
}

function togglePinApp(appId: string): void {
  const current = state.prefs.pinnedIds.length > 0 ? [...state.prefs.pinnedIds] : dockApps().map((a) => a.id);
  const idx = current.indexOf(appId);
  if (idx >= 0) {
    current.splice(idx, 1);
  } else {
    current.push(appId);
  }
  updatePrefs({ pinnedIds: current });
  renderDock();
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

  // 0. Extension Sync Config shown first when running inside the browser extension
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
      saveExtensionConfig({ serverUrl: srvIn.value, token: tokIn.value });
      await syncFromServer();
      showToast("Sync configuration saved");
    });

    const row = document.createElement("div");
    row.className = "field-row";
    row.append(srvIn, tokIn, saveExtBtn);
    extBlock.append(extLabel, row);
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
    if (wall.source === "immich") {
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
      updatePrefs({ wallpaperId: "tatra-dusk" });
      void renderWallpaper();
      void renderSettingsSheet();
    });
    uploadRow.append(delBtn);
  }

  wallBlock.append(wallLabel, wallGrid, uploadRow);
  elSheetBody.append(wallBlock);

  // 2. Display Toggles
  const displayBlock = document.createElement("div");
  displayBlock.className = "settings-block";
  const displayLabel = document.createElement("div");
  displayLabel.className = "settings-label";
  displayLabel.textContent = "Display";
  const clockStyleRow = document.createElement("div");
  clockStyleRow.className = "toggle-row";
  const clockStyleLabel = document.createElement("span");
  clockStyleLabel.textContent = "Clock font";
  const seg = document.createElement("div");
  seg.className = "segmented";
  const styleOptions: Array<{ id: ClockStyle; label: string }> = [
    { id: "oswald", label: "Condensed" },
    { id: "editorial", label: "Editorial" },
    { id: "minimal", label: "Minimal" },
  ];
  const currentStyle = state.prefs.clockStyle || "oswald";
  for (const opt of styleOptions) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = currentStyle === opt.id ? "segmented-btn active" : "segmented-btn";
    b.textContent = opt.label;
    b.addEventListener("click", () => {
      updatePrefs({ clockStyle: opt.id });
      renderClockAndDate();
      void renderSettingsSheet();
    });
    seg.append(b);
  }
  clockStyleRow.append(clockStyleLabel, seg);

  displayBlock.append(
    displayLabel,
    clockStyleRow,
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

  // 3. Custom Bangs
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
    state.bangs = [
      ...state.bangs.filter((b) => b.trigger !== trigger),
      { trigger, name, urlTemplate, source: "custom" },
    ];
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

  // 4. Personal API Tokens (on web)
  if (!isExtensionContext()) {
    const tokBlock = document.createElement("div");
    tokBlock.className = "settings-block";
    const tokLabel = document.createElement("div");
    tokLabel.className = "settings-label";
    tokLabel.textContent = "Browser extension tokens";

    const nameInput = document.createElement("input");
    nameInput.className = "text-input";
    nameInput.placeholder = "Token name (e.g. Laptop Chrome)";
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

    if (!state.config.authDisabled && state.user.authenticated) {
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

function hostFromUrl(raw: string): string {
  try {
    return new URL(raw).hostname;
  } catch {
    return raw;
  }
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
  elLLMClose.addEventListener("click", () => {
    if (llmAbort) llmAbort.abort();
    elLLMCard.classList.add("hidden");
  });
  elMediaDismiss.addEventListener("click", () => {
    if (state.media?.title) mediaDismissedTitle = state.media.title;
    elMediaPill.classList.add("hidden");
  });

  elCmdForm.addEventListener("submit", (e) => void handleCommandSubmit(e));
  elCmdInput.addEventListener("input", updateCommandUI);
  elCmdInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && currentSuggestions.length > 0) {
      e.preventDefault();
      selectedSuggestionIndex = (selectedSuggestionIndex + 1) % currentSuggestions.length;
      renderSuggestions();
    } else if (e.key === "ArrowUp" && currentSuggestions.length > 0) {
      e.preventDefault();
      selectedSuggestionIndex = (selectedSuggestionIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
      renderSuggestions();
    } else if (e.key === "Escape") {
      elCmdInput.value = "";
      elCmdInput.blur();
      updateCommandUI();
      elLLMCard.classList.add("hidden");
    }
  });

  // Type anywhere on desktop to immediately focus the unified command bar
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
  const openSettings = params.get("settings");

  if (!ask && !saved && !saveError && !openSettings) return;

  window.history.replaceState({}, "", window.location.pathname || "/");

  if (openSettings === "1") {
    openSheet("settings");
    return;
  }

  if (ask) {
    elCmdInput.value = `? ${ask}`;
    elCmdPrefix.textContent = "?";
    elCmdHint.textContent = "Ask AI";
    elCmdHint.classList.remove("hidden");
    void runLLMAsk(ask, true);
    return;
  }

  if (saved === "1") {
    showToast("Saved to Karakeep");
  } else if (saveError === "1") {
    showToast("Could not save link");
  }
}

function switchMode(mode: Mode): void {
  if (state.prefs.mode === mode) return;
  updatePrefs({ mode });
  renderModeButtons();
  renderDock();
}
