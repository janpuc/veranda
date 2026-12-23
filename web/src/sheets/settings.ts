import { analyzeImageTone, createToken, deleteToken, listTokens, logout, resolveProtectedImageUrl } from "../api";
import { el, makePaneHeader, makeRowMeta, makeSegmented, makeSettingsCard, makeSlider, makeToggle } from "../dom";
import { hasBrowserHistoryPermission, requestBrowserHistoryPermission } from "../history";
import {
  deleteLocalWallpaper,
  isExtensionContext,
  isSafariExtension,
  listLocalWallpapers,
  loadExtensionConfig,
  saveExtensionConfig,
  saveLocalWallpaper,
} from "../storage";
import type { ClockStyle, Prefs, Profile, SafariInterceptEngine, ToneOverride, VerandaState, WallpaperItem } from "../types";

export type SettingsTab = "wallpaper" | "clock" | "dock" | "bangs" | "sync";

export interface SettingsSheetDeps {
  titleEl: HTMLElement;
  headerActionsEl: HTMLElement;
  bodyEl: HTMLElement;
  activeTab: SettingsTab;
  setActiveTab: (tab: SettingsTab) => void;
  state: VerandaState;
  wallpapers: WallpaperItem[];
  profiles: Profile[];
  getDockLimits: () => { maxPinned: number; recentCount: number };
  getHistoryCount: () => number;
  syncBrowserHistoryNow: () => Promise<{ collected: number; syncedRemote: number | null }>;
  clearRememberedHistory: () => Promise<boolean>;
  setLocalWallpapers: (walls: WallpaperItem[]) => void;
  setSessionProfile: (id: string | null) => void;
  updatePrefs: (patch: Partial<Prefs>) => void;
  renderWallpaper: () => Promise<void>;
  layoutClockToScene: () => void;
  renderClockAndDate: () => void;
  renderProfileSwitcher: () => void;
  renderDock: () => void;
  syncFromServer: () => Promise<void>;
  showToast: (msg: string) => void;
}

const SETTINGS_ICONS: Record<SettingsTab, string> = {
  wallpaper: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-4.5-4.5L7 20"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  dock: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 16h10"/></svg>`,
  bangs: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>`,
  sync: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l2-2a5 5 0 0 0-7.07-7.07l-1.15 1.15"/><path d="M14 11a5 5 0 0 0-7.54-.54l-2 2a5 5 0 0 0 7.07 7.07l1.15-1.15"/></svg>`,
};

function renderWallpaperTab(pane: HTMLElement, deps: SettingsSheetDeps, rerender: () => void): void {
  const { state } = deps;
  pane.append(makePaneHeader("Wallpaper & Atmosphere", "Choose a curated depth scene or upload your own background."));

  const wallGrid = el("div", "wall-grid");
  for (const wall of deps.wallpapers) {
    const isSelected = wall.id === state.prefs.wallpaperId;
    const btn = el("button", isSelected ? "wall-card selected" : "wall-card");
    btn.type = "button";

    const img = el("img");
    img.alt = wall.name;
    if (wall.source === "immich" || wall.source === "folder") {
      void resolveProtectedImageUrl(wall.bgUrl).then((src) => {
        if (src) img.src = src;
      });
    } else {
      img.src = wall.bgUrl;
    }
    btn.append(img);

    if (wall.fgUrl) btn.append(el("span", "wall-card-badge", "Depth"));
    if (isSelected) btn.append(el("span", "wall-card-check", "✓"));
    btn.append(el("span", "wall-card-name", wall.name));

    btn.addEventListener("click", () => {
      deps.updatePrefs({ wallpaperId: wall.id });
      void deps.renderWallpaper();
      rerender();
    });
    wallGrid.append(btn);
  }

  const uploadRow = el("div", "field-row");
  const fileInput = el("input", "hidden");
  fileInput.type = "file";
  fileInput.accept = "image/*";

  const uploadBtn = el("button", "btn", "Upload custom wallpaper");
  uploadBtn.type = "button";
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
    deps.setLocalWallpapers(await listLocalWallpapers());
    deps.updatePrefs({ wallpaperId: id });
    void deps.renderWallpaper();
    rerender();
    deps.showToast("Wallpaper saved locally");
  });
  uploadRow.append(uploadBtn, fileInput);

  if (state.prefs.wallpaperId.startsWith("local:")) {
    const delBtn = el("button", "btn", "Remove custom");
    delBtn.type = "button";
    delBtn.addEventListener("click", async () => {
      await deleteLocalWallpaper(state.prefs.wallpaperId);
      deps.setLocalWallpapers(await listLocalWallpapers());
      deps.updatePrefs({ wallpaperId: "alpine-dusk" });
      void deps.renderWallpaper();
      rerender();
    });
    uploadRow.append(delBtn);
  }

  const toneCard = makeSettingsCard([
    makeSegmented<ToneOverride>(
      "Contrast tone",
      state.prefs.toneOverride || "auto",
      [{ id: "auto", label: "Auto" }, { id: "dark", label: "Dark" }, { id: "light", label: "Light" }],
      (val) => {
        deps.updatePrefs({ toneOverride: val });
        void deps.renderWallpaper();
        rerender();
      },
      "Automatically matches light and dark wallpapers"
    ),
    makeToggle(
      "Late-night dim",
      state.prefs.autoNightDim,
      (v) => {
        deps.updatePrefs({ autoNightDim: v });
        void deps.renderWallpaper();
      },
      "Softens wallpaper brightness after nightfall"
    ),
  ]);

  pane.append(wallGrid, uploadRow, toneCard);
}

function renderClockTab(pane: HTMLElement, deps: SettingsSheetDeps, rerender: () => void): void {
  const { prefs } = deps.state;
  pane.append(makePaneHeader("Clock & Depth", "Tune typography, skyline tucking, size, and format."));

  const styleCard = makeSettingsCard([
    makeToggle("Show clock", prefs.clockVisible, (v) => {
      deps.updatePrefs({ clockVisible: v });
      deps.renderClockAndDate();
    }),
    makeSegmented<ClockStyle>(
      "Clock font",
      prefs.clockStyle || "oswald",
      [{ id: "oswald", label: "Condensed" }, { id: "editorial", label: "Editorial" }, { id: "minimal", label: "Minimal" }],
      (val) => {
        deps.updatePrefs({ clockStyle: val });
        deps.renderClockAndDate();
        rerender();
      }
    ),
    makeToggle("24-hour time", prefs.clock24h, (v) => {
      deps.updatePrefs({ clock24h: v });
      deps.renderClockAndDate();
    }),
  ]);

  const depthCard = makeSettingsCard([
    makeToggle(
      "Depth cutout",
      prefs.clockDepth !== false,
      (v) => {
        deps.updatePrefs({ clockDepth: v });
        void deps.renderWallpaper();
      },
      "Tuck digits behind foreground mountains and trees"
    ),
    makeToggle(
      "Atmospheric fade",
      prefs.clockFade !== false,
      (v) => {
        deps.updatePrefs({ clockFade: v });
        void deps.renderWallpaper();
      },
      "Subtle vertical glass gradient across digits"
    ),
    makeSlider("Vertical tuck", prefs.clockOffset || 0, -10, 10, 1, (v) => `${v > 0 ? "+" : ""}${v}`, (v) => {
      deps.updatePrefs({ clockOffset: v });
      deps.layoutClockToScene();
    }),
    makeSlider("Clock size", prefs.clockScale || 100, 75, 125, 5, (v) => `${v}%`, (v) => {
      deps.updatePrefs({ clockScale: v });
      deps.layoutClockToScene();
    }),
  ]);

  pane.append(styleCard, depthCard);
}

function renderDockTab(pane: HTMLElement, deps: SettingsSheetDeps): void {
  pane.append(makePaneHeader("Dock Layout", "Control how many pinned and recently opened apps appear on the dock."));
  const { maxPinned, recentCount } = deps.getDockLimits();

  const dockCard = makeSettingsCard([
    makeToggle(
      "Show labels under dock icons",
      Boolean(deps.state.prefs.dockShowLabels),
      (v) => {
        deps.updatePrefs({ dockShowLabels: v });
        deps.renderDock();
      },
      "Off uses a clean icon-only dock with floating hover tooltips"
    ),
    makeSlider(
      "Max pinned apps",
      maxPinned,
      4,
      14,
      1,
      String,
      (v) => {
        deps.updatePrefs({ dockMaxPinned: v });
        deps.renderDock();
      },
      "Apps with dock: include sorted by weight"
    ),
    makeSlider(
      "Recent apps after divider",
      recentCount,
      0,
      6,
      1,
      String,
      (v) => {
        deps.updatePrefs({ dockRecentCount: v });
        deps.renderDock();
      },
      "Recently visited non-pinned apps shown after |"
    ),
  ]);

  const tipCard = el("div", "settings-card");
  const tipBody = el("div", "settings-card-body");
  tipBody.append(
    el("span", "row-sub", "Tip: Open All Apps and click Edit in the header to pin, hide, or change weight and category for any app.")
  );
  tipCard.append(tipBody);
  pane.append(dockCard, tipCard);
}

function renderBangsTab(pane: HTMLElement, deps: SettingsSheetDeps, rerender: () => void): void {
  const { state } = deps;
  pane.append(
    makePaneHeader(
      "Custom Bangs",
      "Include {query} in the URL to make a searchable bang, or omit it for a quick open-only shortcut."
    )
  );

  const addCard = el("div", "settings-card");
  const addBody = el("div", "settings-card-body");

  const trigIn = el("input", "text-input");
  trigIn.placeholder = "Trigger (e.g. docs)";
  const nameIn = el("input", "text-input");
  nameIn.placeholder = "Name (e.g. Go Docs)";
  const urlIn = el("input", "text-input");
  urlIn.style.flex = "2 1 240px";
  urlIn.placeholder = "https://pkg.go.dev/search?q={query}";

  const addBangBtn = el("button", "btn active", "Add bang");
  addBangBtn.type = "button";
  addBangBtn.addEventListener("click", () => {
    const trigger = trigIn.value.trim().replace(/^!/, "").toLowerCase();
    const name = nameIn.value.trim() || trigger;
    const urlTemplate = urlIn.value.trim();
    if (!trigger || !urlTemplate) return;
    const next = [...(state.prefs.customBangs || []).filter((b) => b.trigger !== trigger), { trigger, name, urlTemplate }];
    deps.updatePrefs({ customBangs: next });
    state.bangs = [
      ...state.bangs.filter((b) => b.trigger !== trigger),
      { trigger, name, urlTemplate, searchable: urlTemplate.includes("{query}"), source: "custom" },
    ];
    rerender();
  });

  const row1 = el("div", "field-row");
  row1.append(trigIn, nameIn);
  const row2 = el("div", "field-row");
  row2.append(urlIn, addBangBtn);
  addBody.append(row1, row2);
  addCard.append(addBody);
  pane.append(addCard);

  if ((state.prefs.customBangs || []).length > 0) {
    const listBlock = el("div", "settings-block");
    listBlock.append(el("div", "settings-label", "Your custom bangs"));

    for (const cb of state.prefs.customBangs || []) {
      const item = el("div", "list-item");
      const main = el("div", "list-item-main");
      const txt = el("div", "list-item-text");
      txt.append(
        el("strong", undefined, `${cb.name} · ${cb.urlTemplate.includes("{query}") ? "Search" : "Open"}`),
        el("span", undefined, cb.urlTemplate)
      );
      main.append(el("span", "bang-pill-tag", `!${cb.trigger}`), txt);

      const rm = el("button", "btn", "Remove");
      rm.type = "button";
      rm.addEventListener("click", () => {
        const next = (state.prefs.customBangs || []).filter((b) => b.trigger !== cb.trigger);
        deps.updatePrefs({ customBangs: next });
        state.bangs = state.bangs.filter((b) => !(b.source === "custom" && b.trigger === cb.trigger));
        rerender();
      });
      item.append(main, rm);
      listBlock.append(item);
    }
    pane.append(listBlock);
  }
}

async function renderSyncTab(pane: HTMLElement, deps: SettingsSheetDeps, rerender: () => void): Promise<void> {
  if (isExtensionContext()) {
    pane.append(makePaneHeader("Browser Extension", "Connect this browser to your Veranda server for background sync."));
    const extCfg = loadExtensionConfig();

    const connCard = el("div", "settings-card");
    const connBody = el("div", "settings-card-body");

    const srvIn = el("input", "text-input");
    srvIn.placeholder = "https://veranda.example.com";
    srvIn.value = extCfg.serverUrl;

    const tokIn = el("input", "text-input");
    tokIn.type = "password";
    tokIn.placeholder = "Personal API token";
    tokIn.value = extCfg.token;

    const saveExtBtn = el("button", "btn active", "Save and sync");
    saveExtBtn.type = "button";
    saveExtBtn.addEventListener("click", async () => {
      saveExtensionConfig({ ...loadExtensionConfig(), serverUrl: srvIn.value, token: tokIn.value });
      await deps.syncFromServer();
      rerender();
      deps.showToast("Sync configuration saved");
    });

    const row = el("div", "field-row");
    row.append(srvIn, tokIn, saveExtBtn);
    connBody.append(row);
    connCard.append(connBody);

    const profRow = el("div", "toggle-row");
    const profSel = el("select", "mini-select");
    const autoOpt = el("option", undefined, "Auto (schedule or synced)");
    autoOpt.value = "auto";
    autoOpt.selected = !extCfg.defaultProfile || extCfg.defaultProfile === "auto";
    profSel.append(autoOpt);
    for (const p of deps.profiles) {
      const opt = el("option", undefined, p.name);
      opt.value = p.id;
      opt.selected = extCfg.defaultProfile === p.id;
      profSel.append(opt);
    }
    profSel.addEventListener("change", () => {
      saveExtensionConfig({ ...loadExtensionConfig(), defaultProfile: profSel.value });
      deps.setSessionProfile(profSel.value === "auto" ? null : profSel.value);
      deps.renderProfileSwitcher();
      deps.renderDock();
      deps.showToast("Default browser profile updated");
    });
    profRow.append(makeRowMeta("Default profile for this browser", "Pin a profile on this device without affecting other devices"), profSel);

    const extRows: HTMLElement[] = [];

    if (isSafariExtension()) {
      const safariRow = el("div", "toggle-row");
      const engSel = el("select", "mini-select");
      const engines: Array<{ id: SafariInterceptEngine; label: string }> = [
        { id: "ecosia", label: "Ecosia (Recommended)" },
        { id: "duckduckgo", label: "DuckDuckGo" },
        { id: "bing", label: "Bing" },
        { id: "yahoo", label: "Yahoo" },
        { id: "google", label: "Google" },
        { id: "off", label: "Off" },
      ];
      for (const eng of engines) {
        const opt = el("option", undefined, eng.label);
        opt.value = eng.id;
        opt.selected = (extCfg.safariInterceptEngine || "ecosia") === eng.id;
        engSel.append(opt);
      }
      engSel.addEventListener("change", () => {
        saveExtensionConfig({
          ...loadExtensionConfig(),
          safariInterceptEngine: engSel.value as SafariInterceptEngine,
        });
        deps.showToast(
          engSel.value === "off"
            ? "Safari search redirect disabled"
            : `Safari address-bar queries via ${engSel.value} now route to Veranda`
        );
      });
      safariRow.append(
        makeRowMeta(
          "Safari search engine redirect",
          "Set Safari's search engine to match (pick one different from your Veranda default)"
        ),
        engSel
      );
      extRows.push(safariRow, profRow);
    } else {
      const searchRow = el("div", "toggle-row");
      const searchDesc = extCfg.serverUrl
        ? `Active via ${extCfg.serverUrl}/go (keyword: veranda)`
        : "Local 0 ms bang mode until a Server URL is saved (keyword: veranda)";
      searchRow.append(
        makeRowMeta("Address-bar search engine", searchDesc),
        el("span", "bang-pill-tag", extCfg.serverUrl ? "Synced" : "Local")
      );

      const hasPerm = await hasBrowserHistoryPermission();
      const histEnabled = Boolean(extCfg.browserHistoryEnabled && hasPerm);
      const histToggle = makeToggle(
        "Browser history and bookmarks",
        histEnabled,
        async (v) => {
          if (v && !(await requestBrowserHistoryPermission())) {
            deps.showToast("Browser history permission was not granted");
            rerender();
            return;
          }
          saveExtensionConfig({ ...loadExtensionConfig(), browserHistoryEnabled: v });
          if (v) {
            const res = await deps.syncBrowserHistoryNow();
            deps.showToast(
              res.syncedRemote !== null
                ? `Remembered ${res.collected} sites and synced to Veranda`
                : `Remembered ${res.collected} sites locally`
            );
          } else {
            deps.showToast("Browser history autocomplete disabled");
          }
          rerender();
        },
        "Remember your top visited sites and bookmarks with real favicons"
      );
      extRows.push(searchRow, profRow, histToggle);

      if (histEnabled) {
        const syncToggle = makeToggle(
          "Sync top sites to Veranda",
          extCfg.syncHistoryToServer !== false,
          async (v) => {
            saveExtensionConfig({ ...loadExtensionConfig(), syncHistoryToServer: v });
            if (v) {
              const res = await deps.syncBrowserHistoryNow();
              deps.showToast(
                res.syncedRemote !== null ? `Synced ${res.syncedRemote} sites to Veranda` : "Save a Server URL to sync"
              );
            } else {
              deps.showToast("History sync to server paused (local only)");
            }
            rerender();
          },
          "Share sanitized top sites with your phone PWA and other browsers (strips query params and auth pages)"
        );

        const syncNowRow = el("div", "toggle-row");
        const syncNowBtn = el("button", "btn", "Sync now");
        syncNowBtn.type = "button";
        syncNowBtn.addEventListener("click", async () => {
          syncNowBtn.disabled = true;
          const res = await deps.syncBrowserHistoryNow();
          syncNowBtn.disabled = false;
          deps.showToast(
            res.syncedRemote !== null
              ? `Synced ${res.syncedRemote} sites to Veranda`
              : `Indexed ${res.collected} local sites`
          );
          rerender();
        });
        syncNowRow.append(
          makeRowMeta("Remembered websites", `${deps.getHistoryCount()} sites indexed for 0 ms omnibox recall`),
          syncNowBtn
        );
        extRows.push(syncToggle, syncNowRow);
      }
    }

    pane.append(connCard, makeSettingsCard(extRows));
    return;
  }

  pane.append(
    makePaneHeader("Sync & Account", "Create Personal API tokens for the 0 ms browser extension or address-bar search.")
  );

  const tokCard = el("div", "settings-card");
  const tokBody = el("div", "settings-card-body");

  const nameInput = el("input", "text-input");
  nameInput.placeholder = "Token name (e.g. Work MacBook)";
  const genBtn = el("button", "btn active", "Create token");
  genBtn.type = "button";
  const newTokContainer = el("div");
  const listContainer = el("div", "settings-block");

  const refreshTokenList = async () => {
    const tokens = await listTokens();
    listContainer.innerHTML = "";
    for (const t of tokens) {
      const row = el("div", "list-item");
      const main = el("div", "list-item-text");
      main.append(el("strong", undefined, t.name), el("span", undefined, `Prefix ${t.prefix}`));
      const rev = el("button", "btn", "Revoke");
      rev.type = "button";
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
      deps.showToast("Could not create token");
      return;
    }
    nameInput.value = "";
    newTokContainer.innerHTML = "";
    const box = el("div", "token-box");
    box.style.display = "flex";
    box.style.alignItems = "center";
    box.style.justifyContent = "space-between";
    box.style.gap = "10px";
    const copyBtn = el("button", "btn", "Copy");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", () => {
      void navigator.clipboard?.writeText(res.plaintext);
      deps.showToast("Token copied");
    });
    box.append(el("span", undefined, res.plaintext), copyBtn);
    newTokContainer.append(box);
    await refreshTokenList();
  });

  const row = el("div", "field-row");
  row.append(nameInput, genBtn);
  tokBody.append(row, newTokContainer);
  tokCard.append(tokBody);
  pane.append(tokCard, listContainer);
  void refreshTokenList();

  const histRow = el("div", "toggle-row");
  const clearHistBtn = el("button", "btn", "Clear history");
  clearHistBtn.type = "button";
  clearHistBtn.addEventListener("click", async () => {
    await deps.clearRememberedHistory();
    deps.showToast("Cleared remembered websites");
    rerender();
  });
  histRow.append(
    makeRowMeta(
      "Remembered websites",
      `${deps.getHistoryCount()} sites synced across devices for instant omnibox recall`
    ),
    clearHistBtn
  );
  pane.append(makeSettingsCard([histRow]));

  if (deps.state.config.authMode === "oidc" && deps.state.user.authenticated) {
    const accRow = el("div", "toggle-row");
    const outBtn = el("button", "btn", "Sign out");
    outBtn.type = "button";
    outBtn.addEventListener("click", async () => {
      await logout();
      window.location.reload();
    });
    accRow.append(makeRowMeta(deps.state.user.name || "Signed in", deps.state.user.email || "OIDC session active"), outBtn);
    pane.append(makeSettingsCard([accRow]));
  }
}

export async function renderSettingsSheet(deps: SettingsSheetDeps): Promise<void> {
  deps.titleEl.textContent = "Settings";
  deps.headerActionsEl.innerHTML = "";
  deps.bodyEl.innerHTML = "";

  const rerender = () => void renderSettingsSheet(deps);
  const layout = el("div", "settings-layout");
  const nav = el("nav", "settings-nav");
  nav.setAttribute("aria-label", "Settings sections");

  const tabs: Array<{ id: SettingsTab; label: string }> = [
    { id: "wallpaper", label: "Wallpaper" },
    { id: "clock", label: "Clock" },
    { id: "dock", label: "Dock" },
    { id: "bangs", label: "Bangs" },
    { id: "sync", label: isExtensionContext() ? "Extension" : "Sync & Account" },
  ];

  for (const t of tabs) {
    const btn = el("button", deps.activeTab === t.id ? "settings-nav-btn active" : "settings-nav-btn");
    btn.type = "button";
    btn.innerHTML = `${SETTINGS_ICONS[t.id]}<span></span>`;
    (btn.lastElementChild as HTMLElement).textContent = t.label;
    btn.addEventListener("click", () => {
      deps.setActiveTab(t.id);
      deps.activeTab = t.id;
      rerender();
    });
    nav.append(btn);
  }

  const pane = el("div", "settings-pane");
  switch (deps.activeTab) {
    case "wallpaper":
      renderWallpaperTab(pane, deps, rerender);
      break;
    case "clock":
      renderClockTab(pane, deps, rerender);
      break;
    case "dock":
      renderDockTab(pane, deps);
      break;
    case "bangs":
      renderBangsTab(pane, deps, rerender);
      break;
    case "sync":
      await renderSyncTab(pane, deps, rerender);
      break;
  }

  layout.append(nav, pane);
  deps.bodyEl.append(layout);
}
