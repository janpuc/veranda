export type Tone = "dark" | "light";
export type ToneOverride = "auto" | "dark" | "light";
export type ClockStyle = "oswald" | "editorial" | "minimal";
export type DockPolicy = "include" | "exclude" | "auto";
export type SearchPolicy = "include" | "exclude";

export interface ProfileSchedule {
  days?: string[];
  start?: string;
  end?: string;
}

export interface Profile {
  id: string;
  name: string;
  schedule?: ProfileSchedule;
}

export interface ProfileRule {
  hidden?: boolean;
  dock?: DockPolicy;
  search?: SearchPolicy;
  weight?: number;
}

export interface AppItem {
  id: string;
  name: string;
  category: string;
  description?: string;
  url: string;
  searchUrl?: string;
  iconUrl: string;
  bang?: string;
  dock: DockPolicy;
  search: SearchPolicy;
  weight: number;
  profiles?: string[];
  profileRules?: Record<string, ProfileRule>;
  status: "ok" | "degraded" | "down" | "unknown";
  source: string;
}

export interface AppOverride {
  dock?: DockPolicy;
  search?: SearchPolicy;
  weight?: number;
  name?: string;
  category?: string;
  icon?: string;
  bang?: string;
  profiles?: string[];
}

export interface BangItem {
  trigger: string;
  aliases?: string[];
  name: string;
  urlTemplate: string;
  openUrl?: string;
  searchable?: boolean;
  iconUrl?: string;
  appId?: string;
  source: "builtin" | "app" | "custom" | "config";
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

export interface HourlyWeather {
  time: string;
  tempC: number;
  icon: string;
  precipProb: number;
}

export interface DailyWeather {
  date: string;
  day: string;
  minC: number;
  maxC: number;
  icon: string;
  precipProb: number;
}

export interface WeatherInfo {
  tempC: number;
  feelsLikeC: number;
  condition: string;
  icon: string;
  location?: string;
  humidity?: number;
  windKmh?: number;
  precipProb?: number;
  sunrise?: string;
  sunset?: string;
  hourly?: HourlyWeather[];
  daily?: DailyWeather[];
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
  anchorY?: number;
  clockHeight?: number;
}

export interface NoteItem {
  id: string;
  text: string;
  createdAt?: string;
}

export interface AISource {
  title: string;
  url: string;
  host: string;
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
  profile: string;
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
  dockShowLabels: boolean;
  appOverrides: Record<string, AppOverride>;
  customBangs: CustomBang[];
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
  notesEnabled: boolean;
  notesProvider?: string;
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
  profiles: Profile[];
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

export type SafariInterceptEngine = "off" | "ecosia" | "duckduckgo" | "bing" | "yahoo" | "google";

export interface ExtensionSyncConfig {
  serverUrl: string;
  token: string;
  browserHistoryEnabled?: boolean;
  defaultProfile?: string; // "" or "auto" = schedule/synced, otherwise profile ID
  safariInterceptEngine?: SafariInterceptEngine;
}

export interface BookmarkItem {
  id: string;
  title: string;
  url: string;
}
