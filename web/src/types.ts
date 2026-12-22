export type Mode = "chill" | "work";
export type Tone = "dark" | "light";
export type ToneOverride = "auto" | "dark" | "light";
export type ClockStyle = "oswald" | "editorial" | "minimal";
export type DockPolicy = "include" | "exclude" | "auto";
export type SearchPolicy = "include" | "exclude";

export interface AppItem {
  id: string;
  name: string;
  group: string;
  description?: string;
  url: string;
  iconUrl: string;
  bang?: string;
  dock: DockPolicy;
  search: SearchPolicy;
  weight: number;
  modes: Mode[];
  status: "ok" | "degraded" | "down" | "unknown";
  source: string;
}

export interface AppOverride {
  dock?: DockPolicy;
  search?: SearchPolicy;
  weight?: number;
  name?: string;
  icon?: string;
  bang?: string;
  modes?: Mode[];
}

export interface BangItem {
  trigger: string;
  name: string;
  urlTemplate: string;
  iconUrl?: string;
  source: "builtin" | "app" | "custom" | "plugin";
}

export interface CustomBang {
  trigger: string;
  name: string;
  urlTemplate: string;
}

export interface CommandMeta {
  id: string;
  trigger: string;
  name: string;
  placeholder?: string;
  toast?: string;
}

export interface WeatherInfo {
  tempC: number;
  feelsLikeC: number;
  condition: string;
  icon: string;
  location?: string;
  updatedAt: string;
}

export interface MediaState {
  playing: boolean;
  title?: string;
  subtitle?: string;
  app?: string;
  updatedAt?: string;
}

export interface AmbientPill {
  id: string;
  text: string;
  tone?: "neutral" | "warn";
}

export interface SceneItem {
  id: string;
  name: string;
}

export interface WallpaperItem {
  id: string;
  name: string;
  source: "bundled" | "immich" | "folder" | "local";
  bgUrl: string;
  fgUrl?: string;
  focalDesktop: string;
  focalMobile: string;
  tone: Tone;
  themeColor: string;
  clockTop?: number;
}

export interface HistoryEntry {
  url: string;
  appId?: string;
  title: string;
  host: string;
  iconUrl?: string;
  visitCount: number;
  lastVisitedAt: string;
}

export interface Prefs {
  mode: Mode;
  wallpaperId: string;
  toneOverride: ToneOverride;
  autoNightDim: boolean;
  clock24h: boolean;
  clockVisible: boolean;
  clockStyle: ClockStyle;
  clockDepth: boolean;
  clockOffset: number;
  clockScale: number;
  clockFade: boolean;
  dockMaxPinned: number;
  dockRecentCount: number;
  appOverrides: Record<string, AppOverride>;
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
  authMode: "none" | "forward_auth" | "oidc";
  aiEnabled: boolean;
  bookmarksEnabled: boolean;
  actionsEnabled: boolean;
  dockMaxPinned: number;
  dockRecentCount: number;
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
  commands: CommandMeta[];
  weather?: WeatherInfo;
  media?: MediaState;
  ambientPills?: AmbientPill[];
  scenes: SceneItem[];
  wallpapers: WallpaperItem[];
  history: HistoryEntry[];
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
  browserHistoryEnabled?: boolean;
}

export interface BookmarkItem {
  id: string;
  title: string;
  url: string;
}
