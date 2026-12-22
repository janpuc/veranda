package config

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"os"
	"strconv"
	"strings"
)

type Config struct {
	ListenAddr string
	PublicURL  string
	DataDir    string

	SearchURL       string
	SuggestURL      string
	DiscoverDefault []string
	K8sDisabled     bool
	Kubeconfig      string
	DemoApps        bool

	AuthDisabled      bool
	OIDCIssuer        string
	OIDCClientID      string
	OIDCClientSecret  string
	OIDCAllowedGroups []string
	SessionSecret     string

	LLMBaseURL      string
	LLMAPIKey       string
	LLMModel        string
	LLMAmbientBrief bool

	WeatherLat      string
	WeatherLon      string
	WeatherLocation string

	GatusURL string

	KarakeepURL    string
	KarakeepAPIKey string

	ImmichURL     string
	ImmichAPIKey  string
	ImmichAlbumID string

	HAURL           string
	HAToken         string
	HAWeatherEntity string
	HAMediaEntities []string
	HAScenes        []string

	NightStartHour int
	NightEndHour   int
}

func Load() (*Config, error) {
	cfg := &Config{
		ListenAddr:      envStr("VERANDA_LISTEN_ADDR", ":8080"),
		PublicURL:       strings.TrimRight(envStr("VERANDA_PUBLIC_URL", "http://localhost:8080"), "/"),
		DataDir:         envStr("VERANDA_DATA_DIR", "/data"),
		SearchURL:       envStr("VERANDA_SEARCH_URL", "https://www.google.com/search?q={query}"),
		SuggestURL:      envStr("VERANDA_SUGGEST_URL", ""),
		DiscoverDefault: envCSV("VERANDA_DISCOVER_DEFAULT", "httproute,ingress"),
		K8sDisabled:     envBool("VERANDA_K8S_DISABLED", false),
		Kubeconfig:      envStr("VERANDA_KUBECONFIG", ""),
		DemoApps:        envBool("VERANDA_DEMO_APPS", false),

		AuthDisabled:      envBool("VERANDA_AUTH_DISABLED", false),
		OIDCIssuer:        strings.TrimRight(envStr("VERANDA_OIDC_ISSUER", ""), "/"),
		OIDCClientID:      envStr("VERANDA_OIDC_CLIENT_ID", ""),
		OIDCClientSecret:  envStr("VERANDA_OIDC_CLIENT_SECRET", ""),
		OIDCAllowedGroups: envCSV("VERANDA_OIDC_ALLOWED_GROUPS", ""),
		SessionSecret:     envStr("VERANDA_SESSION_SECRET", ""),

		LLMBaseURL:      strings.TrimRight(envStr("VERANDA_LLM_BASE_URL", ""), "/"),
		LLMAPIKey:       envStr("VERANDA_LLM_API_KEY", ""),
		LLMModel:        envStr("VERANDA_LLM_MODEL", "local/qwen3-1.7b"),
		LLMAmbientBrief: envBool("VERANDA_LLM_AMBIENT_BRIEF", false),

		WeatherLat:      envStr("VERANDA_WEATHER_LAT", ""),
		WeatherLon:      envStr("VERANDA_WEATHER_LON", ""),
		WeatherLocation: envStr("VERANDA_WEATHER_LOCATION", ""),

		GatusURL: strings.TrimRight(envStr("VERANDA_GATUS_URL", ""), "/"),

		KarakeepURL:    strings.TrimRight(envStr("VERANDA_KARAKEEP_URL", ""), "/"),
		KarakeepAPIKey: envStr("VERANDA_KARAKEEP_API_KEY", ""),

		ImmichURL:     strings.TrimRight(envStr("VERANDA_IMMICH_URL", ""), "/"),
		ImmichAPIKey:  envStr("VERANDA_IMMICH_API_KEY", ""),
		ImmichAlbumID: envStr("VERANDA_IMMICH_ALBUM_ID", ""),

		HAURL:           strings.TrimRight(envStr("VERANDA_HA_URL", ""), "/"),
		HAToken:         envStr("VERANDA_HA_TOKEN", ""),
		HAWeatherEntity: envStr("VERANDA_HA_WEATHER_ENTITY", ""),
		HAMediaEntities: envCSV("VERANDA_HA_MEDIA_ENTITIES", ""),
		HAScenes:        envCSV("VERANDA_HA_SCENES", ""),

		NightStartHour: envInt("VERANDA_NIGHT_START_HOUR", 22),
		NightEndHour:   envInt("VERANDA_NIGHT_END_HOUR", 6),
	}

	if !cfg.AuthDisabled {
		if cfg.OIDCIssuer == "" || cfg.OIDCClientID == "" {
			return nil, errors.New("VERANDA_OIDC_ISSUER and VERANDA_OIDC_CLIENT_ID are required unless VERANDA_AUTH_DISABLED=true")
		}
		if len(cfg.SessionSecret) < 32 {
			return nil, errors.New("VERANDA_SESSION_SECRET must be at least 32 characters unless VERANDA_AUTH_DISABLED=true")
		}
	} else if cfg.SessionSecret == "" {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		cfg.SessionSecret = hex.EncodeToString(b)
	}

	return cfg, nil
}

func (c *Config) LLMEnabled() bool {
	return c.LLMBaseURL != ""
}

func (c *Config) KarakeepEnabled() bool {
	return c.KarakeepURL != "" && c.KarakeepAPIKey != ""
}

func (c *Config) HAEnabled() bool {
	return c.HAURL != "" && c.HAToken != ""
}

func (c *Config) ImmichEnabled() bool {
	return c.ImmichURL != "" && c.ImmichAPIKey != "" && c.ImmichAlbumID != ""
}

func (c *Config) WeatherEnabled() bool {
	return (c.WeatherLat != "" && c.WeatherLon != "") || (c.HAEnabled() && c.HAWeatherEntity != "")
}

func (c *Config) DiscoverKind(kind string) bool {
	k := strings.ToLower(kind)
	for _, d := range c.DiscoverDefault {
		if strings.ToLower(d) == k {
			return true
		}
	}
	return false
}

func envStr(key, fallback string) string {
	if v, ok := os.LookupEnv(key); ok {
		return strings.TrimSpace(v)
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	v := envStr(key, "")
	if v == "" {
		return fallback
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return fallback
	}
	return b
}

func envInt(key string, fallback int) int {
	v := envStr(key, "")
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}

func envCSV(key, fallback string) []string {
	raw := envStr(key, fallback)
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			out = append(out, p)
		}
	}
	return out
}
