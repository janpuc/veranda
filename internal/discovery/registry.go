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
	"g": {}, "b": {}, "gmap": {}, "gm": {}, "gmaps": {},
	"y": {}, "yt": {}, "gh": {}, "w": {}, "wiki": {},
	"m": {}, "r": {}, "reddit": {}, "gi": {}, "tr": {},
	"ddg": {}, "so": {}, "mdn": {}, "imdb": {}, "k8s": {},
	"arch": {}, "npm": {}, "pypi": {}, "hub": {}, "save": {},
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

// Apps merges all discovery sources, deduplicates split-horizon routes sharing
// the same canonical URL, sorts deterministically by weight, and assigns bangs.
func (r *Registry) Apps() []model.App {
	r.mu.RLock()
	// Precedence: demo < kubernetes < crd < docker < static
	orderedSources := []string{"demo", "kubernetes", "crd", "docker", "static"}
	byCanonical := make(map[string]model.App)
	for _, src := range orderedSources {
		// Deterministic iteration order within a source so merge results never jitter
		ids := make([]string, 0, len(r.sources[src]))
		for id := range r.sources[src] {
			ids = append(ids, id)
		}
		sort.Strings(ids)

		for _, id := range ids {
			app := r.sources[src][id]
			key := canonicalURL(app.URL)
			if key == "" {
				key = id
			}
			if prev, exists := byCanonical[key]; exists {
				byCanonical[key] = mergeDuplicateApp(prev, app)
			} else {
				byCanonical[key] = app
			}
		}
	}
	r.mu.RUnlock()

	out := make([]model.App, 0, len(byCanonical))
	for _, a := range byCanonical {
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

func mergeDuplicateApp(base, next model.App) model.App {
	// Higher-precedence source (e.g. VerandaEntry CRD or static) wins over auto-discovered routes.
	if sourceRank(next.Source) > sourceRank(base.Source) {
		return next
	}
	// Within the same source (e.g. envoy-external + envoy-internal HTTPRoutes),
	// prefer explicit annotations, cleaner non-internal name, and lower weight.
	res := base
	if next.Weight < res.Weight {
		res.Weight = next.Weight
	}
	if res.Dock == "auto" && next.Dock != "auto" {
		res.Dock = next.Dock
	}
	if next.Search == "exclude" {
		res.Search = "exclude"
	}
	if res.IconSpec == "" && next.IconSpec != "" {
		res.IconSpec = next.IconSpec
	}
	if res.Description == "" && next.Description != "" {
		res.Description = next.Description
	}
	if res.Bang == "" && next.Bang != "" {
		res.Bang = next.Bang
	}
	if res.SearchURL == "" && next.SearchURL != "" {
		res.SearchURL = next.SearchURL
	}
	if res.StatusKey == "" && next.StatusKey != "" {
		res.StatusKey = next.StatusKey
	}
	// Prefer shorter cleaner title (e.g. "Immich" over "Immich Internal")
	if len(next.Name) > 0 && len(next.Name) < len(res.Name) {
		res.Name = next.Name
	}
	if len(next.ProfileRules) > 0 {
		if res.ProfileRules == nil {
			res.ProfileRules = make(map[string]model.ProfileRule)
		}
		for k, v := range next.ProfileRules {
			res.ProfileRules[k] = v
		}
	}
	return res
}

func sourceRank(src string) int {
	switch src {
	case "static":
		return 5
	case "docker":
		return 4
	case "crd":
		return 3
	case "kubernetes":
		return 2
	default:
		return 1
	}
}

func canonicalURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return strings.ToLower(strings.TrimRight(strings.TrimSpace(raw), "/"))
	}
	p := strings.TrimRight(u.Path, "/")
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host) + p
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
		cat := strings.TrimSpace(s.Category)
		if cat == "" {
			cat = strings.TrimSpace(s.Group)
		}
		if cat == "" {
			cat = "Apps"
		}
		weight := 100
		if s.Weight != nil {
			weight = *s.Weight
		}
		apps = append(apps, model.App{
			ID:           id,
			Name:         name,
			Category:     cat,
			Description:  strings.TrimSpace(s.Description),
			URL:          strings.TrimSpace(s.URL),
			SearchURL:    strings.TrimSpace(s.SearchURL),
			IconSpec:     strings.TrimSpace(s.Icon),
			Bang:         strings.ToLower(strings.TrimPrefix(strings.TrimSpace(s.Bang), "!")),
			Dock:         normalizeDock(s.Dock),
			Search:       normalizeSearch(s.Search),
			Weight:       weight,
			Profiles:     normalizeProfiles(s.Profiles),
			ProfileRules: s.ProfileRules,
			StatusKey:    strings.TrimSpace(s.StatusKey),
			Status:       "ok",
			Source:       "static",
		})
	}
	r.setSource("static", apps)
}

func parseMetadataApp(prefix, id, defaultCategory, resourceName, defaultURL, source string, meta map[string]string, discoverDefault bool) (model.App, bool) {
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
	cat, _ := get("category")
	if cat == "" {
		cat, _ = get("group")
	}
	if cat == "" {
		cat = titleCase(defaultCategory)
	}
	if cat == "" {
		cat = "Apps"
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
	profilesRaw, _ := get("profiles")
	if profilesRaw == "" {
		profilesRaw, _ = get("modes")
	}
	bangRaw, _ := get("bang")
	searchURLRaw, _ := get("search-url")
	if searchURLRaw == "" {
		searchURLRaw, _ = get("searchUrl")
	}
	iconRaw, _ := get("icon")
	descRaw, _ := get("description")
	statusKey, _ := get("status-key")

	profileRules := parseProfileRuleAnnotations(prefix, meta)

	return model.App{
		ID:           id,
		Name:         name,
		Category:     cat,
		Description:  descRaw,
		URL:          appURL,
		SearchURL:    searchURLRaw,
		IconSpec:     iconRaw,
		Bang:         strings.ToLower(strings.TrimPrefix(bangRaw, "!")),
		Dock:         normalizeDock(dockRaw),
		Search:       normalizeSearch(searchRaw),
		Weight:       weight,
		Profiles:     parseCSVList(profilesRaw),
		ProfileRules: profileRules,
		StatusKey:    statusKey,
		Status:       "ok",
		Source:       source,
	}, true
}

// Parses annotations like getveranda.dev/profile.work.dock=include or getveranda.dev/profile.chill.hidden=true
func parseProfileRuleAnnotations(prefix string, meta map[string]string) map[string]model.ProfileRule {
	var out map[string]model.ProfileRule
	for k, v := range meta {
		var rest string
		if strings.HasPrefix(k, prefix+"/profile.") {
			rest = strings.TrimPrefix(k, prefix+"/profile.")
		} else if strings.HasPrefix(k, prefix+".profile.") {
			rest = strings.TrimPrefix(k, prefix+".profile.")
		} else {
			continue
		}
		parts := strings.SplitN(rest, ".", 2)
		if len(parts) != 2 {
			continue
		}
		profID := strings.ToLower(strings.TrimSpace(parts[0]))
		field := strings.ToLower(strings.TrimSpace(parts[1]))
		if profID == "" {
			continue
		}
		if out == nil {
			out = make(map[string]model.ProfileRule)
		}
		rule := out[profID]
		val := strings.TrimSpace(v)
		switch field {
		case "hidden":
			b := strings.EqualFold(val, "true")
			rule.Hidden = &b
		case "dock":
			rule.Dock = normalizeDock(val)
		case "search":
			rule.Search = normalizeSearch(val)
		case "weight":
			if n, err := strconv.Atoi(val); err == nil {
				rule.Weight = &n
			}
		}
		out[profID] = rule
	}
	return out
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

func parseCSVList(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var out []string
	for _, p := range strings.Split(raw, ",") {
		if s := strings.ToLower(strings.TrimSpace(p)); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func normalizeProfiles(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := make([]string, 0, len(in))
	for _, p := range in {
		if s := strings.ToLower(strings.TrimSpace(p)); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func deriveDisplayName(resourceName, rawURL string) string {
	base := resourceName
	for _, suffix := range []string{"-internal", "-external", "-app", "-route", "-httproute", "-ingress"} {
		if strings.HasSuffix(strings.ToLower(base), suffix) && len(base) > len(suffix) {
			base = base[:len(base)-len(suffix)]
		}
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
		{ID: "demo/plex", Name: "Plex", Category: "Media", Description: "Movies and series", URL: "https://plex.example.com", IconSpec: "plex", Bang: "p", Dock: "include", Search: "include", Weight: 10, Profiles: []string{"chill"}, Status: "ok", Source: "demo"},
		{ID: "demo/home-assistant", Name: "Home Assistant", Category: "Home", Description: "Lights and climate", URL: "https://ha.example.com", IconSpec: "home-assistant", Bang: "ha", Dock: "include", Search: "include", Weight: 20, Status: "ok", Source: "demo"},
		{ID: "demo/karakeep", Name: "Karakeep", Category: "Reading", Description: "Saved articles and links", URL: "https://keep.example.com", IconSpec: "karakeep", Bang: "k", Dock: "include", Search: "include", Weight: 30, Status: "ok", Source: "demo"},
		{ID: "demo/grafana", Name: "Grafana", Category: "Observability", Description: "Metrics and dashboards", URL: "https://grafana.example.com", IconSpec: "grafana", Bang: "gr", Dock: "include", Search: "include", Weight: 40, Profiles: []string{"work"}, Status: "ok", Source: "demo"},
		{ID: "demo/immich", Name: "Immich", Category: "Media", Description: "Photo library", URL: "https://immich.example.com", IconSpec: "immich", Bang: "im", Dock: "include", Search: "include", Weight: 50, Status: "ok", Source: "demo"},
		{ID: "demo/forgejo", Name: "Forgejo", Category: "Dev", Description: "Git repositories", URL: "https://git.example.com", IconSpec: "forgejo", Bang: "fg", Dock: "include", Search: "include", Weight: 60, Profiles: []string{"work"}, Status: "ok", Source: "demo"},
		{ID: "demo/qbittorrent", Name: "qBittorrent", Category: "Downloads", Description: "Torrent client", URL: "https://qb.example.com", IconSpec: "qbittorrent", Bang: "qb", Dock: "auto", Search: "include", Weight: 70, Status: "ok", Source: "demo"},
		{ID: "demo/sabnzbd", Name: "SABnzbd", Category: "Downloads", Description: "Usenet downloader", URL: "https://sab.example.com", IconSpec: "sabnzbd", Bang: "sab", Dock: "auto", Search: "include", Weight: 80, Status: "ok", Source: "demo"},
		{ID: "demo/atuin", Name: "Atuin", Category: "Dev", Description: "Shell history sync", URL: "https://atuin.example.com", IconSpec: "atuin", Bang: "at", Dock: "auto", Search: "include", Weight: 90, Profiles: []string{"work"}, Status: "ok", Source: "demo"},
	}
}
