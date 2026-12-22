package model

type ProfileSchedule struct {
	Days  []string `json:"days,omitempty" yaml:"days,omitempty"` // mon,tue,wed,thu,fri,sat,sun
	Start string   `json:"start,omitempty" yaml:"start,omitempty"` // HH:MM
	End   string   `json:"end,omitempty" yaml:"end,omitempty"`     // HH:MM
}

type Profile struct {
	ID       string           `json:"id" yaml:"id"`
	Name     string           `json:"name" yaml:"name"`
	Schedule *ProfileSchedule `json:"schedule,omitempty" yaml:"schedule,omitempty"`
}

type ProfileRule struct {
	Hidden *bool  `json:"hidden,omitempty" yaml:"hidden,omitempty"`
	Dock   string `json:"dock,omitempty" yaml:"dock,omitempty"`     // "include" | "exclude" | "auto"
	Search string `json:"search,omitempty" yaml:"search,omitempty"` // "include" | "exclude"
	Weight *int   `json:"weight,omitempty" yaml:"weight,omitempty"`
}

type App struct {
	ID           string                 `json:"id"`
	Name         string                 `json:"name"`
	Category     string                 `json:"category"`
	Description  string                 `json:"description,omitempty"`
	URL          string                 `json:"url"`
	SearchURL    string                 `json:"searchUrl,omitempty"`
	IconSpec     string                 `json:"-"`
	IconURL      string                 `json:"iconUrl"`
	Bang         string                 `json:"bang,omitempty"`
	Dock         string                 `json:"dock"`   // "include" | "exclude" | "auto"
	Search       string                 `json:"search"` // "include" | "exclude"
	Weight       int                    `json:"weight"`
	Profiles     []string               `json:"profiles,omitempty"` // empty = all profiles
	ProfileRules map[string]ProfileRule `json:"profileRules,omitempty"`
	StatusKey    string                 `json:"-"`
	Status       string                 `json:"status"` // "ok" | "degraded" | "down"
	Source       string                 `json:"source"`
}

type AppOverride struct {
	Dock     string   `json:"dock,omitempty"`   // "" | "include" | "exclude" | "auto"
	Search   string   `json:"search,omitempty"` // "" | "include" | "exclude"
	Weight   *int     `json:"weight,omitempty"`
	Name     string   `json:"name,omitempty"`
	Category string   `json:"category,omitempty"`
	Icon     string   `json:"icon,omitempty"`
	Bang     string   `json:"bang,omitempty"`
	Profiles []string `json:"profiles,omitempty"`
}

type Bang struct {
	Trigger     string   `json:"trigger"`
	Aliases     []string `json:"aliases,omitempty"`
	Name        string   `json:"name"`
	URLTemplate string   `json:"urlTemplate"`
	OpenURL     string   `json:"openUrl,omitempty"`
	Searchable  bool     `json:"searchable"`
	IconURL     string   `json:"iconUrl,omitempty"`
	AppID       string   `json:"appId,omitempty"`
	Source      string   `json:"source"` // "builtin" | "app" | "custom" | "config"
}

type CustomBang struct {
	Trigger     string `json:"trigger"`
	Name        string `json:"name"`
	URLTemplate string `json:"urlTemplate"`
}

type HourlyWeather struct {
	Time       string `json:"time"` // HH:00
	TempC      int    `json:"tempC"`
	Icon       string `json:"icon"`
	PrecipProb int    `json:"precipProb"`
}

type DailyWeather struct {
	Date       string `json:"date"` // YYYY-MM-DD
	Day        string `json:"day"`  // Mon, Tue
	MinC       int    `json:"minC"`
	MaxC       int    `json:"maxC"`
	Icon       string `json:"icon"`
	PrecipProb int    `json:"precipProb"`
}

type Weather struct {
	TempC        int             `json:"tempC"`
	FeelsLikeC   int             `json:"feelsLikeC"`
	Condition    string          `json:"condition"`
	Icon         string          `json:"icon"`
	Location     string          `json:"location,omitempty"`
	Humidity     int             `json:"humidity,omitempty"`
	WindKmh      int             `json:"windKmh,omitempty"`
	PrecipProb   int             `json:"precipProb,omitempty"`
	Sunrise      string          `json:"sunrise,omitempty"`
	Sunset       string          `json:"sunset,omitempty"`
	Hourly       []HourlyWeather `json:"hourly,omitempty"`
	Daily        []DailyWeather  `json:"daily,omitempty"`
	UpdatedAt    string          `json:"updatedAt"`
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
	Trigger     string `json:"trigger"`
	Name        string `json:"name"`
	Placeholder string `json:"placeholder,omitempty"`
	Toast       string `json:"toast,omitempty"`
}

type Wallpaper struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Source       string  `json:"source"` // "bundled" | "immich" | "folder" | "local"
	BgURL        string  `json:"bgUrl"`
	FgURL        string  `json:"fgUrl,omitempty"`
	FocalDesktop string  `json:"focalDesktop"`
	FocalMobile  string  `json:"focalMobile"`
	Tone         string  `json:"tone"` // "dark" | "light"
	ThemeColor   string  `json:"themeColor"`
	AnchorY      float64 `json:"anchorY,omitempty"`      // normalized 0..1 horizon line in image
	ClockHeight  float64 `json:"clockHeight,omitempty"`  // normalized clock height relative to image height
}

type Bookmark struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
}

type NoteItem struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	CreatedAt string `json:"createdAt,omitempty"`
}

type AISource struct {
	Title string `json:"title"`
	URL   string `json:"url"`
	Host  string `json:"host"`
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
	Profile         string                 `json:"profile"`
	WallpaperID     string                 `json:"wallpaperId"`
	ToneOverride    string                 `json:"toneOverride"` // "auto" | "dark" | "light"
	AutoNightDim    bool                   `json:"autoNightDim"`
	Clock24h        bool                   `json:"clock24h"`
	ClockVisible    bool                   `json:"clockVisible"`
	ClockStyle      string                 `json:"clockStyle"`  // "oswald" | "editorial" | "minimal"
	ClockDepth      bool                   `json:"clockDepth"`
	ClockOffset     int                    `json:"clockOffset"` // -12 to +12
	ClockScale      int                    `json:"clockScale"`  // 75 to 125
	ClockFade       bool                   `json:"clockFade"`
	DockMaxPinned   int                    `json:"dockMaxPinned"`   // 0 = server default
	DockRecentCount int                    `json:"dockRecentCount"` // -1 = server default
	DockShowLabels  bool                   `json:"dockShowLabels"`
	AppOverrides    map[string]AppOverride `json:"appOverrides"`
	CustomBangs     []CustomBang           `json:"customBangs"`
	UpdatedAt       string                 `json:"updatedAt"`
}
