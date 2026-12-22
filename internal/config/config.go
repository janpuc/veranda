package config

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/janpuc/veranda/internal/model"
)

var envVarRe = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}`)

type Config struct {
	Server    ServerConfig       `yaml:"server"`
	Auth      AuthConfig         `yaml:"auth"`
	Profiles  []model.Profile    `yaml:"profiles,omitempty"`
	Bangs     []model.CustomBang `yaml:"bangs,omitempty"`
	Discovery DiscoveryConfig    `yaml:"discovery"`
	Dock      DockConfig         `yaml:"dock"`
	Plugins   PluginsConfig      `yaml:"plugins"`
}

type ServerConfig struct {
	ListenAddr       string `yaml:"listenAddr"`
	PublicURL        string `yaml:"publicUrl"`
	DataDir          string `yaml:"dataDir"`
	AnnotationPrefix string `yaml:"annotationPrefix"`
	SearchURL        string `yaml:"searchUrl"`
	SuggestURL       string `yaml:"suggestUrl"`
	NightStartHour   int    `yaml:"nightStartHour"`
	NightEndHour     int    `yaml:"nightEndHour"`
}

type AuthConfig struct {
	Mode          string            `yaml:"mode"` // "none" | "forward_auth" | "oidc"
	SessionSecret string            `yaml:"sessionSecret"`
	OIDC          OIDCConfig        `yaml:"oidc"`
	ForwardAuth   ForwardAuthConfig `yaml:"forwardAuth"`
}

type OIDCConfig struct {
	Issuer        string   `yaml:"issuer"`
	ClientID      string   `yaml:"clientId"`
	ClientSecret  string   `yaml:"clientSecret"`
	AllowedGroups []string `yaml:"allowedGroups"`
}

type ForwardAuthConfig struct {
	UserHeader    string   `yaml:"userHeader"`
	EmailHeader   string   `yaml:"emailHeader"`
	NameHeader    string   `yaml:"nameHeader"`
	GroupsHeader  string   `yaml:"groupsHeader"`
	AllowedGroups []string `yaml:"allowedGroups"`
}

type DiscoveryConfig struct {
	Kubernetes *K8sDiscoveryConfig    `yaml:"kubernetes,omitempty"`
	Docker     *DockerDiscoveryConfig `yaml:"docker,omitempty"`
	Static     []StaticAppConfig      `yaml:"static,omitempty"`
	Demo       bool                   `yaml:"demo,omitempty"`
}

type K8sDiscoveryConfig struct {
	Enabled      *bool    `yaml:"enabled,omitempty"`
	DefaultKinds []string `yaml:"defaultKinds,omitempty"`
	SyncCRD      bool     `yaml:"syncCrd,omitempty"` // optionally mirror discovered routes into VerandaEntry CRs
	Kubeconfig   string   `yaml:"kubeconfig,omitempty"`
}

type DockerDiscoveryConfig struct {
	Enabled       *bool  `yaml:"enabled,omitempty"`
	Host          string `yaml:"host,omitempty"`
	DefaultScheme string `yaml:"defaultScheme,omitempty"`
}

type StaticAppConfig struct {
	ID           string                       `yaml:"id"`
	Name         string                       `yaml:"name"`
	Category     string                       `yaml:"category"`
	Group        string                       `yaml:"group"` // alias for category
	Description  string                       `yaml:"description"`
	URL          string                       `yaml:"url"`
	SearchURL    string                       `yaml:"searchUrl,omitempty"`
	Icon         string                       `yaml:"icon"`
	Bang         string                       `yaml:"bang"`
	Dock         string                       `yaml:"dock"`   // "include" | "exclude" | "auto"
	Search       string                       `yaml:"search"` // "include" | "exclude"
	Weight       *int                         `yaml:"weight"`
	Profiles     []string                     `yaml:"profiles,omitempty"`
	ProfileRules map[string]model.ProfileRule `yaml:"profileRules,omitempty"`
	StatusKey    string                       `yaml:"statusKey"`
}

type DockConfig struct {
	MaxPinned   int `yaml:"maxPinned"`
	RecentCount int `yaml:"recentCount"`
}

type PluginsConfig struct {
	Weather        *WeatherPluginConfig    `yaml:"weather,omitempty"`
	Status         *StatusPluginConfig     `yaml:"status,omitempty"`
	Media          *MediaPluginConfig      `yaml:"media,omitempty"`
	Wallpapers     *WallpapersPluginConfig `yaml:"wallpapers,omitempty"`
	Bookmarks      *BookmarksPluginConfig  `yaml:"bookmarks,omitempty"`
	Notes          *NotesPluginConfig      `yaml:"notes,omitempty"`
	Actions        *ActionsPluginConfig    `yaml:"actions,omitempty"`
	AI             *AIPluginConfig         `yaml:"ai,omitempty"`
	CustomCommands []CustomCommandConfig   `yaml:"customCommands,omitempty"`
	CustomAmbient  []CustomAmbientConfig   `yaml:"customAmbient,omitempty"`
}

type WeatherPluginConfig struct {
	Provider string `yaml:"provider"` // "open-meteo" | "home-assistant"
	Lat      string `yaml:"lat,omitempty"`
	Lon      string `yaml:"lon,omitempty"`
	Location string `yaml:"location,omitempty"`
	URL      string `yaml:"url,omitempty"`
	Token    string `yaml:"token,omitempty"`
	Entity   string `yaml:"entity,omitempty"`
}

type StatusPluginConfig struct {
	Provider string `yaml:"provider"` // "gatus" | "uptime-kuma"
	URL      string `yaml:"url"`
	Slug     string `yaml:"slug,omitempty"`
}

type MediaPluginConfig struct {
	Provider string   `yaml:"provider"` // "home-assistant" | "plex" | "jellyfin"
	URL      string   `yaml:"url"`
	Token    string   `yaml:"token"`
	Entities []string `yaml:"entities,omitempty"`
}

type WallpapersPluginConfig struct {
	Provider string `yaml:"provider"` // "immich" | "folder"
	URL      string `yaml:"url,omitempty"`
	APIKey   string `yaml:"apiKey,omitempty"`
	AlbumID  string `yaml:"albumId,omitempty"`
	Dir      string `yaml:"dir,omitempty"`
}

type BookmarksPluginConfig struct {
	Provider string `yaml:"provider"` // "karakeep" | "linkding"
	URL      string `yaml:"url"`
	APIKey   string `yaml:"apiKey"`
}

type NotesPluginConfig struct {
	Provider string `yaml:"provider"` // "karakeep" | "memos"
	URL      string `yaml:"url"`
	APIKey   string `yaml:"apiKey"`
}

type ActionsPluginConfig struct {
	Provider string   `yaml:"provider"` // "home-assistant"
	URL      string   `yaml:"url"`
	Token    string   `yaml:"token"`
	Scenes   []string `yaml:"scenes,omitempty"`
}

type AIPluginConfig struct {
	Provider  string `yaml:"provider"` // "openai"
	BaseURL   string `yaml:"baseUrl"`
	APIKey    string `yaml:"apiKey,omitempty"`
	Model     string `yaml:"model"`
	SearchURL string `yaml:"searchUrl,omitempty"` // SearXNG JSON search URL (e.g. http://searxng:8080/search?q={query}&format=json)
}

type CustomCommandConfig struct {
	ID          string            `yaml:"id,omitempty"`
	Trigger     string            `yaml:"trigger"`
	Name        string            `yaml:"name"`
	Placeholder string            `yaml:"placeholder,omitempty"`
	Method      string            `yaml:"method,omitempty"`
	URL         string            `yaml:"url"`
	Headers     map[string]string `yaml:"headers,omitempty"`
	Body        string            `yaml:"body,omitempty"`
	Toast       string            `yaml:"toast,omitempty"`
}

type CustomAmbientConfig struct {
	ID       string            `yaml:"id,omitempty"`
	Name     string            `yaml:"name"`
	Interval string            `yaml:"interval,omitempty"`
	URL      string            `yaml:"url"`
	Headers  map[string]string `yaml:"headers,omitempty"`
	ShowWhen string            `yaml:"showWhen,omitempty"`
	Template string            `yaml:"template"`
	Tone     string            `yaml:"tone,omitempty"`
}

func Default() *Config {
	return &Config{
		Server: ServerConfig{
			ListenAddr:       ":8080",
			PublicURL:        "http://localhost:8080",
			DataDir:          "/data",
			AnnotationPrefix: "getveranda.dev",
			SearchURL:        "https://www.google.com/search?q={query}",
			NightStartHour:   22,
			NightEndHour:     6,
		},
		Auth: AuthConfig{
			Mode: "none",
			ForwardAuth: ForwardAuthConfig{
				UserHeader:   "Remote-User",
				EmailHeader:  "Remote-Email",
				NameHeader:   "Remote-Name",
				GroupsHeader: "Remote-Groups",
			},
		},
		Profiles: []model.Profile{
			{ID: "chill", Name: "Chill"},
			{ID: "work", Name: "Work"},
		},
		Dock: DockConfig{
			MaxPinned:   8,
			RecentCount: 3,
		},
	}
}

func Load() (*Config, error) {
	cfg := Default()

	configPath := strings.TrimSpace(os.Getenv("VERANDA_CONFIG"))
	if configPath == "" {
		for _, candidate := range []string{"/config/veranda.yaml", "./veranda.yaml"} {
			if _, err := os.Stat(candidate); err == nil {
				configPath = candidate
				break
			}
		}
	}

	if configPath != "" {
		raw, err := os.ReadFile(configPath)
		if err != nil {
			return nil, fmt.Errorf("read config %s: %w", configPath, err)
		}
		expanded := expandEnv(string(raw))
		if err := yaml.Unmarshal([]byte(expanded), cfg); err != nil {
			return nil, fmt.Errorf("parse config %s: %w", configPath, err)
		}
	}

	applyEnvOverrides(cfg)
	if err := normalizeAndValidate(cfg); err != nil {
		return nil, err
	}
	return cfg, nil
}

func expandEnv(input string) string {
	return envVarRe.ReplaceAllStringFunc(input, func(match string) string {
		parts := envVarRe.FindStringSubmatch(match)
		if len(parts) < 2 {
			return match
		}
		if val, ok := os.LookupEnv(parts[1]); ok && val != "" {
			return val
		}
		if len(parts) >= 3 {
			return parts[2]
		}
		return ""
	})
}

func applyEnvOverrides(cfg *Config) {
	if v := strings.TrimSpace(os.Getenv("VERANDA_LISTEN_ADDR")); v != "" {
		cfg.Server.ListenAddr = v
	}
	if v := strings.TrimSpace(os.Getenv("VERANDA_PUBLIC_URL")); v != "" {
		cfg.Server.PublicURL = v
	}
	if v := strings.TrimSpace(os.Getenv("VERANDA_DATA_DIR")); v != "" {
		cfg.Server.DataDir = v
	}
	if v := strings.TrimSpace(os.Getenv("VERANDA_SEARCH_URL")); v != "" {
		cfg.Server.SearchURL = v
	}
	if v := strings.TrimSpace(os.Getenv("VERANDA_SUGGEST_URL")); v != "" {
		cfg.Server.SuggestURL = v
	}
	if strings.EqualFold(strings.TrimSpace(os.Getenv("VERANDA_DEMO_APPS")), "true") {
		cfg.Discovery.Demo = true
	}
}

func normalizeAndValidate(cfg *Config) error {
	cfg.Server.PublicURL = strings.TrimRight(strings.TrimSpace(cfg.Server.PublicURL), "/")
	if cfg.Server.ListenAddr == "" {
		cfg.Server.ListenAddr = ":8080"
	}
	if cfg.Server.DataDir == "" {
		cfg.Server.DataDir = "/data"
	}
	cfg.Server.AnnotationPrefix = strings.TrimRight(strings.TrimSpace(cfg.Server.AnnotationPrefix), "/.")
	if cfg.Server.AnnotationPrefix == "" {
		cfg.Server.AnnotationPrefix = "getveranda.dev"
	}
	if cfg.Server.SearchURL == "" {
		cfg.Server.SearchURL = "https://www.google.com/search?q={query}"
	}
	if cfg.Dock.MaxPinned <= 0 {
		cfg.Dock.MaxPinned = 8
	}
	if cfg.Dock.RecentCount < 0 {
		cfg.Dock.RecentCount = 3
	}

	if len(cfg.Profiles) == 0 {
		cfg.Profiles = []model.Profile{{ID: "default", Name: "Default"}}
	}
	for i := range cfg.Profiles {
		cfg.Profiles[i].ID = strings.ToLower(strings.TrimSpace(cfg.Profiles[i].ID))
		if cfg.Profiles[i].ID == "" {
			cfg.Profiles[i].ID = fmt.Sprintf("profile-%d", i+1)
		}
		if strings.TrimSpace(cfg.Profiles[i].Name) == "" {
			cfg.Profiles[i].Name = strings.ToUpper(cfg.Profiles[i].ID[:1]) + cfg.Profiles[i].ID[1:]
		}
	}

	cfg.Auth.Mode = strings.ToLower(strings.TrimSpace(cfg.Auth.Mode))
	if cfg.Auth.Mode == "" {
		cfg.Auth.Mode = "none"
	}
	switch cfg.Auth.Mode {
	case "none", "forward_auth":
		if cfg.Auth.SessionSecret == "" {
			b := make([]byte, 32)
			_, _ = rand.Read(b)
			cfg.Auth.SessionSecret = hex.EncodeToString(b)
		}
		if cfg.Auth.ForwardAuth.UserHeader == "" {
			cfg.Auth.ForwardAuth.UserHeader = "Remote-User"
		}
		if cfg.Auth.ForwardAuth.EmailHeader == "" {
			cfg.Auth.ForwardAuth.EmailHeader = "Remote-Email"
		}
		if cfg.Auth.ForwardAuth.NameHeader == "" {
			cfg.Auth.ForwardAuth.NameHeader = "Remote-Name"
		}
		if cfg.Auth.ForwardAuth.GroupsHeader == "" {
			cfg.Auth.ForwardAuth.GroupsHeader = "Remote-Groups"
		}
	case "oidc":
		cfg.Auth.OIDC.Issuer = strings.TrimRight(strings.TrimSpace(cfg.Auth.OIDC.Issuer), "/")
		if cfg.Auth.OIDC.Issuer == "" || cfg.Auth.OIDC.ClientID == "" {
			return errors.New("auth.oidc.issuer and auth.oidc.clientId are required when auth.mode is oidc")
		}
		if len(cfg.Auth.SessionSecret) < 32 {
			return errors.New("auth.sessionSecret must be at least 32 characters when auth.mode is oidc")
		}
	default:
		return fmt.Errorf("unsupported auth.mode %q (expected none, forward_auth, or oidc)", cfg.Auth.Mode)
	}

	if cfg.Discovery.Kubernetes != nil && len(cfg.Discovery.Kubernetes.DefaultKinds) == 0 {
		cfg.Discovery.Kubernetes.DefaultKinds = []string{"httproute", "ingress"}
	}
	if cfg.Discovery.Docker != nil {
		if cfg.Discovery.Docker.Host == "" {
			cfg.Discovery.Docker.Host = "unix:///var/run/docker.sock"
		}
		if cfg.Discovery.Docker.DefaultScheme == "" {
			cfg.Discovery.Docker.DefaultScheme = "https"
		}
	}
	return nil
}

func (c *Config) K8sEnabled() bool {
	if c.Discovery.Kubernetes == nil {
		return false
	}
	if c.Discovery.Kubernetes.Enabled == nil {
		return true
	}
	return *c.Discovery.Kubernetes.Enabled
}

func (c *Config) DockerEnabled() bool {
	if c.Discovery.Docker == nil {
		return false
	}
	if c.Discovery.Docker.Enabled == nil {
		return true
	}
	return *c.Discovery.Docker.Enabled
}

func (c *Config) K8sDiscoverKind(kind string) bool {
	if c.Discovery.Kubernetes == nil {
		return false
	}
	k := strings.ToLower(kind)
	for _, d := range c.Discovery.Kubernetes.DefaultKinds {
		if strings.ToLower(d) == k {
			return true
		}
	}
	return false
}
