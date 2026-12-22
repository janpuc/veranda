package discovery

import (
	"context"
	"log/slog"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/model"
)

var reservedBangs = map[string]struct{}{
	"g":    {},
	"b":    {},
	"gmap": {},
	"gh":   {},
	"yt":   {},
	"w":    {},
	"m":    {},
	"r":    {},
	"save": {},
}

type Registry struct {
	cfg      *config.Config
	logger   *slog.Logger
	onChange func()

	mu      sync.RWMutex
	sources map[string]map[string]model.App // provider -> id -> App
}

func NewRegistry(cfg *config.Config, logger *slog.Logger, onChange func()) *Registry {
	r := &Registry{
		cfg:      cfg,
		logger:   logger,
		onChange: onChange,
		sources:  make(map[string]map[string]model.App),
	}
	r.loadStatic()
	if cfg.Discovery.Demo {
		r.setSource("demo", demoApps())
	}
	return r
}

func (r *Registry) Start(ctx context.Context) error {
	if r.cfg.K8sEnabled() {
		if err := r.startKubernetes(ctx); err != nil {
			r.logger.Warn("kubernetes discovery failed", "error", err)
		}
	}
	if r.cfg.DockerEnabled() {
		r.startDocker(ctx)
	}
	return nil
}

func (r *Registry) Apps() []model.App {
	r.mu.RLock()
	merged := make(map[string]model.App)
	// Precedence: demo < kubernetes < docker < static (static config overrides discovered)
	for _, src := range []string{"demo", "kubernetes", "docker", "static"} {
		for id, app := range r.sources[src] {
			merged[id] = app
		}
	}
	r.mu.RUnlock()

	out := make([]model.App, 0, len(merged))
	for _, a := range merged {
		out = append(out, a)
	}

	sort.Slice(out, func(i, j int) bool {
		if out[i].Weight != out[j].Weight {
			return out[i].Weight < out[j].Weight
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].ID < out[j].ID
	})

	assignAutoBangs(out)
	return out
}

func (r *Registry) setSource(source string, apps []model.App) {
	m := make(map[string]model.App, len(apps))
	for _, a := range apps {
		m[a.ID] = a
	}
	r.mu.Lock()
	r.sources[source] = m
	r.mu.Unlock()
	r.notify()
}

func (r *Registry) upsert(source, id string, app model.App, include bool) {
	r.mu.Lock()
	if r.sources[source] == nil {
		r.sources[source] = make(map[string]model.App)
	}
	if include {
		r.sources[source][id] = app
	} else {
		delete(r.sources[source], id)
	}
	r.mu.Unlock()
	r.notify()
}

func (r *Registry) remove(source, id string) {
	r.mu.Lock()
	if r.sources[source] != nil {
		delete(r.sources[source], id)
	}
	r.mu.Unlock()
	r.notify()
}

func (r *Registry) notify() {
	if r.onChange != nil {
		r.onChange()
	}
}

func (r *Registry) loadStatic() {
	if len(r.cfg.Discovery.Static) == 0 {
		return
	}
	apps := make([]model.App, 0, len(r.cfg.Discovery.Static))
	for _, s := range r.cfg.Discovery.Static {
		if strings.TrimSpace(s.URL) == "" {
			continue
		}
		id := strings.TrimSpace(s.ID)
		if id == "" {
			id = "static/" + slugifyName(s.Name)
		}
		name := strings.TrimSpace(s.Name)
		if name == "" {
			name = deriveDisplayName(id, s.URL)
		}
		group := strings.TrimSpace(s.Group)
		if group == "" {
			group = "Apps"
		}
		weight := 100
		if s.Weight != nil {
			weight = *s.Weight
		}
		modes := s.Modes
		if len(modes) == 0 {
			modes = []string{"chill", "work"}
		}
		apps = append(apps, model.App{
			ID:          id,
			Name:        name,
			Group:       group,
			Description: strings.TrimSpace(s.Description),
			URL:         strings.TrimSpace(s.URL),
			IconSpec:    strings.TrimSpace(s.Icon),
			Bang:        strings.ToLower(strings.TrimPrefix(strings.TrimSpace(s.Bang), "!")),
			Dock:        normalizeDock(s.Dock),
			Search:      normalizeSearch(s.Search),
			Weight:      weight,
			Modes:       modes,
			StatusKey:   strings.TrimSpace(s.StatusKey),
			Status:      "ok",
			Source:      "static",
		})
	}
	r.setSource("static", apps)
}

func parseMetadataApp(prefix, id, defaultGroup, resourceName, defaultURL, source string, meta map[string]string, discoverDefault bool) (model.App, bool) {
	get := func(key string) (string, bool) {
		if v, ok := meta[prefix+"/"+key]; ok {
			return strings.TrimSpace(v), true
		}
		if v, ok := meta[prefix+"."+key]; ok {
			return strings.TrimSpace(v), true
		}
		return "", false
	}

	if v, ok := get("hidden"); ok && strings.EqualFold(v, "true") {
		return model.App{}, false
	}
	if v, ok := get("enabled"); ok {
		if !strings.EqualFold(v, "true") {
			return model.App{}, false
		}
	} else if v, ok := get("enable"); ok {
		if !strings.EqualFold(v, "true") {
			return model.App{}, false
		}
	} else if !discoverDefault {
		return model.App{}, false
	}

	appURL, _ := get("url")
	if appURL == "" {
		appURL = defaultURL
	}
	if appURL == "" {
		return model.App{}, false
	}

	name, _ := get("name")
	if name == "" {
		name = deriveDisplayName(resourceName, appURL)
	}
	group, _ := get("group")
	if group == "" {
		group = titleCase(defaultGroup)
	}
	if group == "" {
		group = "Apps"
	}

	weight := 100
	if rawW, ok := get("weight"); ok && rawW != "" {
		if n, err := strconv.Atoi(rawW); err == nil {
			weight = n
		}
	} else if rawO, ok := get("order"); ok && rawO != "" {
		if n, err := strconv.Atoi(rawO); err == nil {
			weight = n
		}
	}

	dockRaw, _ := get("dock")
	searchRaw, _ := get("search")
	modesRaw, _ := get("modes")
	bangRaw, _ := get("bang")
	iconRaw, _ := get("icon")
	descRaw, _ := get("description")
	statusKey, _ := get("status-key")

	return model.App{
		ID:          id,
		Name:        name,
		Group:       group,
		Description: descRaw,
		URL:         appURL,
		IconSpec:    iconRaw,
		Bang:        strings.ToLower(strings.TrimPrefix(bangRaw, "!")),
		Dock:        normalizeDock(dockRaw),
		Search:      normalizeSearch(searchRaw),
		Weight:      weight,
		Modes:       parseModes(modesRaw),
		StatusKey:   statusKey,
		Status:      "ok",
		Source:      source,
	}, true
}

func normalizeDock(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "include", "true", "yes", "pin":
		return "include"
	case "exclude", "false", "no", "hide":
		return "exclude"
	default:
		return "auto"
	}
}

func normalizeSearch(v string) string {
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "exclude", "false", "no", "hide":
		return "exclude"
	default:
		return "include"
	}
}

func parseModes(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{"chill", "work"}
	}
	var out []string
	for _, p := range strings.Split(raw, ",") {
		m := strings.ToLower(strings.TrimSpace(p))
		if m == "chill" || m == "work" {
			out = append(out, m)
		}
	}
	if len(out) == 0 {
		return []string{"chill", "work"}
	}
	return out
}

func deriveDisplayName(resourceName, rawURL string) string {
	base := resourceName
	for _, suffix := range []string{"-route", "-httproute", "-ingress"} {
		base = strings.TrimSuffix(base, suffix)
	}
	if base == "" {
		if u, err := url.Parse(rawURL); err == nil && u.Hostname() != "" {
			base = strings.Split(u.Hostname(), ".")[0]
		}
	}
	return titleCase(base)
}

func titleCase(s string) string {
	parts := strings.FieldsFunc(s, func(r rune) bool {
		return r == '-' || r == '_' || r == '.' || unicode.IsSpace(r)
	})
	for i, p := range parts {
		runes := []rune(p)
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		parts[i] = string(runes)
	}
	return strings.Join(parts, " ")
}

func slugifyName(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		} else {
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-")
}

func assignAutoBangs(apps []model.App) {
	used := make(map[string]struct{}, len(reservedBangs)+len(apps))
	for k := range reservedBangs {
		used[k] = struct{}{}
	}
	for _, a := range apps {
		if a.Bang != "" {
			used[a.Bang] = struct{}{}
		}
	}
	for i := range apps {
		if apps[i].Bang != "" || apps[i].Search == "exclude" {
			continue
		}
		cand := nextAutoBang(apps[i].Name, used)
		if cand != "" {
			apps[i].Bang = cand
			used[cand] = struct{}{}
		}
	}
}

func nextAutoBang(name string, used map[string]struct{}) string {
	words := strings.FieldsFunc(strings.ToLower(name), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsDigit(r)
	})
	if len(words) == 0 {
		return ""
	}
	var candidates []string
	if len(words) >= 2 {
		var initials strings.Builder
		for _, w := range words {
			initials.WriteByte(w[0])
		}
		candidates = append(candidates, initials.String())
	}
	first := words[0]
	for n := 1; n <= len(first) && n <= 4; n++ {
		candidates = append(candidates, first[:n])
	}
	joined := strings.Join(words, "")
	if len(joined) > 4 {
		candidates = append(candidates, joined[:4])
	}
	candidates = append(candidates, joined)

	for _, c := range candidates {
		if c == "" {
			continue
		}
		if _, exists := used[c]; !exists {
			return c
		}
	}
	return ""
}

func demoApps() []model.App {
	return []model.App{
		{ID: "demo/plex", Name: "Plex", Group: "Media", Description: "Movies and series", URL: "https://plex.example.com", IconSpec: "plex", Bang: "p", Dock: "include", Search: "include", Weight: 10, Modes: []string{"chill"}, Status: "ok", Source: "demo"},
		{ID: "demo/home-assistant", Name: "Home Assistant", Group: "Home", Description: "Lights and climate", URL: "https://ha.example.com", IconSpec: "home-assistant", Bang: "ha", Dock: "include", Search: "include", Weight: 20, Modes: []string{"chill", "work"}, Status: "ok", Source: "demo"},
		{ID: "demo/karakeep", Name: "Karakeep", Group: "Reading", Description: "Saved articles and links", URL: "https://keep.example.com", IconSpec: "karakeep", Bang: "k", Dock: "include", Search: "include", Weight: 30, Modes: []string{"chill", "work"}, Status: "ok", Source: "demo"},
		{ID: "demo/grafana", Name: "Grafana", Group: "Observability", Description: "Metrics and dashboards", URL: "https://grafana.example.com", IconSpec: "grafana", Bang: "gr", Dock: "include", Search: "include", Weight: 40, Modes: []string{"work"}, Status: "ok", Source: "demo"},
		{ID: "demo/immich", Name: "Immich", Group: "Media", Description: "Photo library", URL: "https://immich.example.com", IconSpec: "immich", Bang: "im", Dock: "include", Search: "include", Weight: 50, Modes: []string{"chill", "work"}, Status: "ok", Source: "demo"},
		{ID: "demo/forgejo", Name: "Forgejo", Group: "Dev", Description: "Git repositories", URL: "https://git.example.com", IconSpec: "forgejo", Bang: "fg", Dock: "include", Search: "include", Weight: 60, Modes: []string{"work"}, Status: "ok", Source: "demo"},
		{ID: "demo/qbittorrent", Name: "qBittorrent", Group: "Downloads", Description: "Torrent client", URL: "https://qb.example.com", IconSpec: "qbittorrent", Bang: "qb", Dock: "auto", Search: "include", Weight: 70, Modes: []string{"chill", "work"}, Status: "ok", Source: "demo"},
		{ID: "demo/sabnzbd", Name: "SABnzbd", Group: "Downloads", Description: "Usenet downloader", URL: "https://sab.example.com", IconSpec: "sabnzbd", Bang: "sab", Dock: "auto", Search: "include", Weight: 80, Modes: []string{"chill", "work"}, Status: "ok", Source: "demo"},
		{ID: "demo/atuin", Name: "Atuin", Group: "Dev", Description: "Shell history sync", URL: "https://atuin.example.com", IconSpec: "atuin", Bang: "at", Dock: "auto", Search: "include", Weight: 90, Modes: []string{"work"}, Status: "ok", Source: "demo"},
		{ID: "demo/internal-webhook", Name: "Internal Webhook", Group: "System", Description: "Background receiver", URL: "https://hook.example.com", IconSpec: "", Dock: "exclude", Search: "exclude", Weight: 200, Modes: []string{"work"}, Status: "ok", Source: "demo"},
	}
}
