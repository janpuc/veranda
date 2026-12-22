package model

type App struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Group       string   `json:"group"`
	Description string   `json:"description,omitempty"`
	URL         string   `json:"url"`
	IconSpec    string   `json:"-"`
	IconURL     string   `json:"iconUrl"`
	Bang        string   `json:"bang,omitempty"`
	Dock        string   `json:"dock"`   // "include" | "exclude" | "auto"
	Search      string   `json:"search"` // "include" | "exclude"
	Weight      int      `json:"weight"`
	Modes       []string `json:"modes"`
	StatusKey   string   `json:"-"`
	Status      string   `json:"status"` // "ok" | "degraded" | "down"
	Source      string   `json:"source"`
}

type AppOverride struct {
	Dock   string   `json:"dock,omitempty"`   // "" | "include" | "exclude" | "auto"
	Search string   `json:"search,omitempty"` // "" | "include" | "exclude"
	Weight *int     `json:"weight,omitempty"`
	Name   string   `json:"name,omitempty"`
	Icon   string   `json:"icon,omitempty"`
	Bang   string   `json:"bang,omitempty"`
	Modes  []string `json:"modes,omitempty"`
}

type Bang struct {
	Trigger     string `json:"trigger"`
	Name        string `json:"name"`
	URLTemplate string `json:"urlTemplate"`
	IconURL     string `json:"iconUrl,omitempty"`
	Source      string `json:"source"` // "builtin" | "app" | "custom" | "plugin"
}

type CustomBang struct {
	Trigger     string `json:"trigger"`
	Name        string `json:"name"`
	URLTemplate string `json:"urlTemplate"`
}

type Weather struct {
	TempC      int    `json:"tempC"`
	FeelsLikeC int    `json:"feelsLikeC"`
	Condition  string `json:"condition"`
	Icon       string `json:"icon"`
	Location   string `json:"location,omitempty"`
	UpdatedAt  string `json:"updatedAt"`
}

type MediaState struct {
	Playing   bool   `json:"playing"`
	Title     string `json:"title,omitempty"`
	Subtitle  string `json:"subtitle,omitempty"`
	App       string `json:"app,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

type AmbientPill struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	Tone string `json:"tone,omitempty"` // "neutral" | "warn"
}

type Scene struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type CommandMeta struct {
	ID          string `json:"id"`
	Trigger     string `json:"trigger"` // e.g. "!clip" or ">backup"
	Name        string `json:"name"`
	Placeholder string `json:"placeholder,omitempty"`
	Toast       string `json:"toast,omitempty"`
}

type Wallpaper struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Source       string `json:"source"` // "bundled" | "immich" | "folder" | "local"
	BgURL        string `json:"bgUrl"`
	FgURL        string `json:"fgUrl,omitempty"`
	FocalDesktop string `json:"focalDesktop"`
	FocalMobile  string `json:"focalMobile"`
	Tone         string `json:"tone"` // "dark" | "light"
	ThemeColor   string `json:"themeColor"`
	ClockTop     int    `json:"clockTop,omitempty"` // tuned default vh offset for depth alignment
}

type Bookmark struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
}

type HistoryEntry struct {
	URL           string `json:"url"`
	AppID         string `json:"appId,omitempty"`
	Title         string `json:"title"`
	Host          string `json:"host"`
	IconURL       string `json:"iconUrl,omitempty"`
	VisitCount    int    `json:"visitCount"`
	LastVisitedAt string `json:"lastVisitedAt"`
}

type Prefs struct {
	Mode            string                 `json:"mode"`
	WallpaperID     string                 `json:"wallpaperId"`
	ToneOverride    string                 `json:"toneOverride"` // "auto" | "dark" | "light"
	AutoNightDim    bool                   `json:"autoNightDim"`
	Clock24h        bool                   `json:"clock24h"`
	ClockVisible    bool                   `json:"clockVisible"`
	ClockStyle      string                 `json:"clockStyle"`  // "oswald" | "editorial" | "minimal"
	ClockDepth      bool                   `json:"clockDepth"`  // hide behind foreground silhouette
	ClockOffset     int                    `json:"clockOffset"` // -12 to +12 vh adjustment
	ClockScale      int                    `json:"clockScale"`  // 75 to 125 percent
	ClockFade       bool                   `json:"clockFade"`
	DockMaxPinned   int                    `json:"dockMaxPinned"`   // 0 = server default
	DockRecentCount int                    `json:"dockRecentCount"` // -1 = server default
	AppOverrides    map[string]AppOverride `json:"appOverrides"`
	CustomBangs     []CustomBang           `json:"customBangs"`
	Scratchpad      string                 `json:"scratchpad"`
	UpdatedAt       string                 `json:"updatedAt"`
}
