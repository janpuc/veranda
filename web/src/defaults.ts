import type { BangItem, Prefs, VerandaState, WallpaperItem } from "./types";

export const BUNDLED_WALLPAPERS: WallpaperItem[] = [
  {
    id: "tatra-dusk",
    name: "Tatra Dusk",
    source: "bundled",
    bgUrl: "./scenes/tatra-dusk-bg.svg",
    fgUrl: "./scenes/tatra-dusk-fg.svg",
    focalDesktop: "50% 62%",
    focalMobile: "50% 68%",
    tone: "dark",
    themeColor: "#162030",
  },
  {
    id: "vistula-fog",
    name: "Vistula Fog",
    source: "bundled",
    bgUrl: "./scenes/vistula-fog-bg.svg",
    fgUrl: "./scenes/vistula-fog-fg.svg",
    focalDesktop: "50% 58%",
    focalMobile: "50% 64%",
    tone: "light",
    themeColor: "#cfd8df",
  },
  {
    id: "kazimierz-rooftops",
    name: "Kazimierz Rooftops",
    source: "bundled",
    bgUrl: "./scenes/kazimierz-rooftops-bg.svg",
    fgUrl: "./scenes/kazimierz-rooftops-fg.svg",
    focalDesktop: "50% 62%",
    focalMobile: "50% 66%",
    tone: "dark",
    themeColor: "#231d2d",
  },
  {
    id: "nordic-pine",
    name: "Nordic Pine",
    source: "bundled",
    bgUrl: "./scenes/nordic-pine-bg.svg",
    fgUrl: "./scenes/nordic-pine-fg.svg",
    focalDesktop: "50% 60%",
    focalMobile: "50% 66%",
    tone: "dark",
    themeColor: "#1a2a2a",
  },
];

export const BUILTIN_BANGS: BangItem[] = [
  { trigger: "g", name: "Google", urlTemplate: "https://www.google.com/search?q={query}", source: "builtin" },
  { trigger: "b", name: "Bing", urlTemplate: "https://www.bing.com/search?q={query}", source: "builtin" },
  { trigger: "gmap", name: "Google Maps", urlTemplate: "https://www.google.com/maps/search/{query}", source: "builtin" },
  { trigger: "gh", name: "GitHub", urlTemplate: "https://github.com/search?q={query}", source: "builtin" },
  { trigger: "yt", name: "YouTube", urlTemplate: "https://www.youtube.com/results?search_query={query}", source: "builtin" },
  { trigger: "w", name: "Wikipedia", urlTemplate: "https://en.wikipedia.org/w/index.php?search={query}", source: "builtin" },
  { trigger: "m", name: "Apple Maps", urlTemplate: "https://maps.apple.com/?q={query}", source: "builtin" },
  { trigger: "r", name: "Reddit", urlTemplate: "https://www.reddit.com/search/?q={query}", source: "builtin" },
];

export function defaultPrefs(): Prefs {
  return {
    mode: "chill",
    wallpaperId: "tatra-dusk",
    autoNightDim: true,
    clock24h: true,
    clockVisible: true,
    clockStyle: "oswald",
    pinnedIds: [],
    hiddenIds: [],
    customBangs: [],
    scratchpad: "",
    updatedAt: "1970-01-01T00:00:00Z",
  };
}

export function defaultState(): VerandaState {
  return {
    version: 1,
    generatedAt: "",
    user: { id: "", name: "", authenticated: false },
    config: {
      searchUrl: "https://www.google.com/search?q={query}",
      authDisabled: false,
      llmEnabled: false,
      karakeepEnabled: false,
      haEnabled: false,
      immichEnabled: false,
      nightStartHour: 22,
      nightEndHour: 6,
    },
    apps: [],
    bangs: BUILTIN_BANGS,
    scenes: [],
    wallpapers: BUNDLED_WALLPAPERS,
    prefs: defaultPrefs(),
  };
}
