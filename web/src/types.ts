export type Mode = "chill" | "work";
export type Tone = "dark" | "light";
export type ClockStyle = "oswald" | "editorial" | "minimal";

export interface AppItem {
  id: string;
  name: string;
  group: string;
  description?: string;
  url: string;
  iconUrl: string;
  bang?: string;
  dock: boolean;
  order: number;
  modes: Mode[];
  status: "ok" | "degraded" | "down" | "unknown";
  source: string;
}

export interface BangItem {
  trigger: string;
  name: string;
  urlTemplate: string;
  source: "builtin" | "app" | "custom";
}

export interface CustomBang {
  trigger: string;
  name: string;
  urlTemplate: string;
}

export interface WeatherInfo {
  tempC: number;
  feelsLikeC: number;
  condition: string;
  icon: string;
  location?: string;
  updatedAt: string;
}

export interface AmbientBrief {
  text: string;
  updatedAt: string;
}

export interface MediaState {
  playing: boolean;
  title?: string;
  subtitle?: string;
  app?: string;
  updatedAt?: string;
}

export interface SceneItem {
  id: string;
  name: string;
}

export interface WallpaperItem {
  id: string;
  name: string;
  source: "bundled" | "immich" | "local";
  bgUrl: string;
  fgUrl?: string;
  focalDesktop: string;
  focalMobile: string;
  tone: Tone;
  themeColor: string;
}

export interface Prefs {
  mode: Mode;
  wallpaperId: string;
  autoNightDim: boolean;
  clock24h: boolean;
  clockVisible: boolean;
  clockStyle: ClockStyle;
  pinnedIds: string[];
  hiddenIds: string[];
  customBangs: CustomBang[];
  scratchpad: string;
  updatedAt: string;
}

export interface StateUser {
  id: string;
  name: string;
  email?: string;
  authenticated: boolean;
}

export interface StateConfig {
  searchUrl: string;
  authDisabled: boolean;
  llmEnabled: boolean;
  karakeepEnabled: boolean;
  haEnabled: boolean;
  immichEnabled: boolean;
  nightStartHour: number;
  nightEndHour: number;
}

export interface VerandaState {
  version: number;
  generatedAt: string;
  user: StateUser;
  config: StateConfig;
  apps: AppItem[];
  bangs: BangItem[];
  weather?: WeatherInfo;
  ambientBrief?: AmbientBrief;
  media?: MediaState;
  scenes: SceneItem[];
  wallpapers: WallpaperItem[];
  prefs: Prefs;
}

export interface APITokenItem {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface ExtensionSyncConfig {
  serverUrl: string;
  token: string;
}

export interface BookmarkItem {
  id: string;
  title: string;
  url: string;
}
