package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"net/http"
	"path"
	"strings"
	"sync/atomic"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/janpuc/veranda/internal/auth"
	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/integrations"
	"github.com/janpuc/veranda/internal/k8s"
	"github.com/janpuc/veranda/internal/llm"
	"github.com/janpuc/veranda/internal/store"
)

type Bang struct {
	Trigger     string `json:"trigger"`
	Name        string `json:"name"`
	URLTemplate string `json:"urlTemplate"`
	Source      string `json:"source"`
}

type Wallpaper struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Source       string `json:"source"`
	BgURL        string `json:"bgUrl"`
	FgURL        string `json:"fgUrl,omitempty"`
	FocalDesktop string `json:"focalDesktop"`
	FocalMobile  string `json:"focalMobile"`
	Tone         string `json:"tone"`
	ThemeColor   string `json:"themeColor"`
}

type StateResponse struct {
	Version      int                     `json:"version"`
	GeneratedAt  string                  `json:"generatedAt"`
	User         StateUser               `json:"user"`
	Config       StateConfig             `json:"config"`
	Apps         []k8s.App               `json:"apps"`
	Bangs        []Bang                  `json:"bangs"`
	Weather      *integrations.Weather   `json:"weather,omitempty"`
	AmbientBrief *llm.AmbientBrief       `json:"ambientBrief,omitempty"`
	Media        *integrations.MediaState `json:"media,omitempty"`
	Scenes       []integrations.Scene    `json:"scenes"`
	Wallpapers   []Wallpaper             `json:"wallpapers"`
	Prefs        store.Prefs             `json:"prefs"`
}

type StateUser struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Email         string `json:"email,omitempty"`
	Authenticated bool   `json:"authenticated"`
}

type StateConfig struct {
	SearchURL       string `json:"searchUrl"`
	AuthDisabled    bool   `json:"authDisabled"`
	LLMEnabled      bool   `json:"llmEnabled"`
	KarakeepEnabled bool   `json:"karakeepEnabled"`
	HAEnabled       bool   `json:"haEnabled"`
	ImmichEnabled   bool   `json:"immichEnabled"`
	NightStartHour  int    `json:"nightStartHour"`
	NightEndHour    int    `json:"nightEndHour"`
}

type Metrics struct {
	AppsDiscovered prometheus.Gauge
	StateRequests  prometheus.Counter
	LLMAskRequests prometheus.Counter
}

type Server struct {
	cfg          *config.Config
	logger       *slog.Logger
	store        *store.Store
	auth         *auth.Manager
	discoverer   *k8s.Discoverer
	icons        *icons.Cache
	integrations *integrations.Manager
	llm          *llm.Client
	staticFS      fs.FS
	metrics       *Metrics
	registry      *prometheus.Registry
	suggestClient *http.Client
	stateRev      atomic.Int64
}

func NewServer(
	cfg *config.Config,
	logger *slog.Logger,
	st *store.Store,
	authMgr *auth.Manager,
	disc *k8s.Discoverer,
	iconCache *icons.Cache,
	intMgr *integrations.Manager,
	llmClient *llm.Client,
	staticFS fs.FS,
) *Server {
	reg := prometheus.NewRegistry()
	m := &Metrics{
		AppsDiscovered: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "veranda_apps_discovered",
			Help: "Number of currently discovered Kubernetes services",
		}),
		StateRequests: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "veranda_state_requests_total",
			Help: "Total requests to /api/state.json",
		}),
		LLMAskRequests: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "veranda_llm_ask_requests_total",
			Help: "Total requests to /api/llm/ask",
		}),
	}
	reg.MustRegister(m.AppsDiscovered, m.StateRequests, m.LLMAskRequests)

	s := &Server{
		cfg:          cfg,
		logger:       logger,
		store:        st,
		auth:         authMgr,
		discoverer:   disc,
		icons:        iconCache,
		integrations: intMgr,
		llm:          llmClient,
		staticFS:      staticFS,
		metrics:       m,
		registry:      reg,
		suggestClient: &http.Client{Timeout: suggestUpstreamTimeout},
	}
	s.stateRev.Store(1)
	return s
}

func (s *Server) BumpRevision() {
	s.stateRev.Add(1)
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Operational endpoints
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.Handle("GET /metrics", promhttp.HandlerFor(s.registry, promhttp.HandlerOpts{}))

	// Browser address-bar search engine and OpenSearch discovery (never blocks on OIDC redirect)
	mux.HandleFunc("GET /go", s.handleGo)
	mux.HandleFunc("GET /go/suggest", s.handleGoSuggest)
	mux.HandleFunc("GET /opensearch.xml", s.handleOpenSearch)

	// Auth endpoints
	mux.HandleFunc("GET /auth/login", s.auth.HandleLogin)
	mux.HandleFunc("GET /auth/callback", s.auth.HandleCallback)
	mux.HandleFunc("POST /auth/logout", s.auth.HandleLogout)

	// Authenticated API endpoints
	mux.Handle("GET /api/state.json", s.auth.RequireAuth(http.HandlerFunc(s.handleState)))
	mux.Handle("PUT /api/prefs", s.auth.RequireAuth(http.HandlerFunc(s.handleSavePrefs)))
	mux.Handle("GET /api/tokens", s.auth.RequireAuth(http.HandlerFunc(s.handleListTokens)))
	mux.Handle("POST /api/tokens", s.auth.RequireAuth(http.HandlerFunc(s.handleCreateToken)))
	mux.Handle("DELETE /api/tokens/{id}", s.auth.RequireAuth(http.HandlerFunc(s.handleDeleteToken)))

	mux.Handle("POST /api/llm/ask", s.auth.RequireAuth(http.HandlerFunc(s.handleLLMAsk)))
	mux.Handle("POST /api/llm/match", s.auth.RequireAuth(http.HandlerFunc(s.handleLLMMatch)))

	mux.Handle("POST /api/actions/karakeep/save", s.auth.RequireAuth(http.HandlerFunc(s.handleKarakeepSave)))
	mux.Handle("GET /api/actions/karakeep/search", s.auth.RequireAuth(http.HandlerFunc(s.handleKarakeepSearch)))
	mux.Handle("POST /api/actions/ha/scene", s.auth.RequireAuth(http.HandlerFunc(s.handleHAScene)))

	// Cached icon and Immich wallpaper proxy
	mux.Handle("GET /api/icons/{id}", s.auth.RequireAuth(http.HandlerFunc(s.icons.HandleServe)))
	mux.Handle("GET /api/wallpapers/immich/{id}", s.auth.RequireAuth(http.HandlerFunc(s.integrations.HandleImmichWallpaper)))

	// Static PWA shell
	mux.HandleFunc("GET /", s.handleStatic)

	return s.withCORSAndHeaders(mux)
}

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"status":"ok"}`))
}

func (s *Server) handleState(w http.ResponseWriter, r *http.Request) {
	s.metrics.StateRequests.Inc()
	user := auth.UserFromContext(r.Context())

	prefs, err := s.store.GetPrefs(r.Context(), user.ID)
	if err != nil {
		s.logger.Error("get prefs failed", "error", err)
		prefs = store.DefaultPrefs()
	}

	apps := s.discoverer.Apps()
	s.metrics.AppsDiscovered.Set(float64(len(apps)))
	for i := range apps {
		apps[i].IconURL = s.icons.IconURL(apps[i].Name, apps[i].IconSpec, apps[i].URL)
		apps[i].Status = s.integrations.GatusStatusFor(apps[i].URL, apps[i].GatusKey)
	}

	bangs := buildBangs(apps, prefs.CustomBangs)
	walls := bundledWallpapers()
	for _, iw := range s.integrations.ImmichWallpapers() {
		walls = append(walls, Wallpaper{
			ID:           iw.ID,
			Name:         iw.Name,
			Source:       iw.Source,
			BgURL:        iw.BgURL,
			FocalDesktop: iw.FocalDesktop,
			FocalMobile:  iw.FocalMobile,
			Tone:         iw.Tone,
			ThemeColor:   iw.ThemeColor,
		})
	}

	state := StateResponse{
		Version:     1,
		GeneratedAt: time.Now().UTC().Format(time.RFC3339),
		User: StateUser{
			ID:            user.ID,
			Name:          user.Name,
			Email:         user.Email,
			Authenticated: true,
		},
		Config: StateConfig{
			SearchURL:       s.cfg.SearchURL,
			AuthDisabled:    s.cfg.AuthDisabled,
			LLMEnabled:      s.llm.Enabled(),
			KarakeepEnabled: s.cfg.KarakeepEnabled(),
			HAEnabled:       s.cfg.HAEnabled(),
			ImmichEnabled:   s.cfg.ImmichEnabled(),
			NightStartHour:  s.cfg.NightStartHour,
			NightEndHour:    s.cfg.NightEndHour,
		},
		Apps:         apps,
		Bangs:        bangs,
		Weather:      s.integrations.Weather(),
		AmbientBrief: s.llm.AmbientBrief(),
		Media:        s.integrations.Media(),
		Scenes:       s.integrations.Scenes(),
		Wallpapers:   walls,
		Prefs:        prefs,
	}

	// Compute deterministic ETag ignoring generatedAt timestamp
	etagState := state
	etagState.GeneratedAt = ""
	etagBytes, _ := json.Marshal(etagState)
	sum := sha256.Sum256(etagBytes)
	etag := `"` + hex.EncodeToString(sum[:12]) + `"`

	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, no-cache")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handleSavePrefs(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var incoming store.Prefs
	if err := json.NewDecoder(io.LimitReader(r.Body, 256*1024)).Decode(&incoming); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json payload")
		return
	}
	saved, err := s.store.SavePrefs(r.Context(), user.ID, incoming)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed saving preferences")
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleListTokens(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	tokens, err := s.store.ListAPITokens(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed listing tokens")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tokens": tokens})
}

func (s *Server) handleCreateToken(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 8*1024)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Browser Extension"
	}
	tok, plain, err := s.store.CreateAPIToken(r.Context(), user.ID, name)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed creating token")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"token":     tok,
		"plaintext": plain,
	})
}

func (s *Server) handleDeleteToken(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	id := r.PathValue("id")
	if id == "" {
		writeError(w, http.StatusBadRequest, "missing token id")
		return
	}
	if err := s.store.DeleteAPIToken(r.Context(), user.ID, id); err != nil {
		writeError(w, http.StatusInternalServerError, "failed deleting token")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleLLMAsk(w http.ResponseWriter, r *http.Request) {
	if !s.llm.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "llm not configured")
		return
	}
	s.metrics.LLMAskRequests.Inc()
	var req struct {
		Query string `json:"query"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil || strings.TrimSpace(req.Query) == "" {
		writeError(w, http.StatusBadRequest, "missing query")
		return
	}
	if err := s.llm.StreamAsk(r.Context(), strings.TrimSpace(req.Query), w); err != nil {
		s.logger.Warn("llm ask failed", "error", err)
	}
}

func (s *Server) handleLLMMatch(w http.ResponseWriter, r *http.Request) {
	if !s.llm.Enabled() {
		writeJSON(w, http.StatusOK, llm.MatchResult{Kind: "none"})
		return
	}
	var req struct {
		Query string `json:"query"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 8*1024)).Decode(&req); err != nil || strings.TrimSpace(req.Query) == "" {
		writeError(w, http.StatusBadRequest, "missing query")
		return
	}
	res, err := s.llm.MatchIntent(r.Context(), strings.TrimSpace(req.Query), s.discoverer.Apps(), s.integrations.Scenes())
	if err != nil {
		writeJSON(w, http.StatusOK, llm.MatchResult{Kind: "none"})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleKarakeepSave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 8*1024)).Decode(&req); err != nil || strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "missing url")
		return
	}
	if err := s.integrations.SaveKarakeepBookmark(r.Context(), req.URL); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"status": "saved"})
}

func (s *Server) handleKarakeepSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, map[string]any{"bookmarks": []integrations.Bookmark{}})
		return
	}
	items, err := s.integrations.SearchKarakeep(r.Context(), q)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bookmarks": items})
}

func (s *Server) handleHAScene(w http.ResponseWriter, r *http.Request) {
	var req struct {
		EntityID string `json:"entityId"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4*1024)).Decode(&req); err != nil || strings.TrimSpace(req.EntityID) == "" {
		writeError(w, http.StatusBadRequest, "missing entityId")
		return
	}
	if err := s.integrations.TriggerHAScene(r.Context(), strings.TrimSpace(req.EntityID)); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "triggered"})
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	cleanPath := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	if cleanPath == "" {
		cleanPath = "index.html"
	}

	f, err := s.staticFS.Open(cleanPath)
	if err != nil {
		cleanPath = "index.html"
		f, err = s.staticFS.Open(cleanPath)
		if err != nil {
			http.NotFound(w, r)
			return
		}
	}
	defer f.Close()

	stat, err := f.Stat()
	if err != nil || stat.IsDir() {
		http.NotFound(w, r)
		return
	}

	switch {
	case cleanPath == "index.html" || cleanPath == "sw.js" || cleanPath == "manifest.json":
		w.Header().Set("Cache-Control", "no-cache")
	case strings.HasPrefix(cleanPath, "assets/") || strings.HasPrefix(cleanPath, "scenes/"):
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	default:
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}

	if rs, ok := f.(io.ReadSeeker); ok {
		http.ServeContent(w, r, stat.Name(), stat.ModTime(), rs)
		return
	}
	data, _ := io.ReadAll(f)
	_, _ = w.Write(data)
}

func (s *Server) withCORSAndHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "same-origin")

		origin := r.Header.Get("Origin")
		if strings.HasPrefix(origin, "chrome-extension://") || strings.HasPrefix(origin, "moz-extension://") {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, If-None-Match")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}

		next.ServeHTTP(w, r)
	})
}

func buildBangs(apps []k8s.App, custom []store.CustomBang) []Bang {
	builtins := []Bang{
		{Trigger: "g", Name: "Google", URLTemplate: "https://www.google.com/search?q={query}", Source: "builtin"},
		{Trigger: "b", Name: "Bing", URLTemplate: "https://www.bing.com/search?q={query}", Source: "builtin"},
		{Trigger: "gmap", Name: "Google Maps", URLTemplate: "https://www.google.com/maps/search/{query}", Source: "builtin"},
		{Trigger: "gh", Name: "GitHub", URLTemplate: "https://github.com/search?q={query}", Source: "builtin"},
		{Trigger: "yt", Name: "YouTube", URLTemplate: "https://www.youtube.com/results?search_query={query}", Source: "builtin"},
		{Trigger: "w", Name: "Wikipedia", URLTemplate: "https://en.wikipedia.org/w/index.php?search={query}", Source: "builtin"},
		{Trigger: "m", Name: "Apple Maps", URLTemplate: "https://maps.apple.com/?q={query}", Source: "builtin"},
		{Trigger: "r", Name: "Reddit", URLTemplate: "https://www.reddit.com/search/?q={query}", Source: "builtin"},
	}

	byTrigger := make(map[string]Bang, len(builtins)+len(apps)+len(custom))
	order := make([]string, 0, len(builtins)+len(apps)+len(custom))
	add := func(b Bang) {
		t := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(b.Trigger), "!"))
		if t == "" || strings.TrimSpace(b.URLTemplate) == "" {
			return
		}
		b.Trigger = t
		if _, exists := byTrigger[t]; !exists {
			order = append(order, t)
		}
		byTrigger[t] = b
	}

	for _, b := range builtins {
		add(b)
	}
	for _, a := range apps {
		if a.Bang != "" {
			add(Bang{
				Trigger:     a.Bang,
				Name:        a.Name,
				URLTemplate: a.URL,
				Source:      "app",
			})
		}
	}
	for _, cb := range custom {
		add(Bang{
			Trigger:     cb.Trigger,
			Name:        cb.Name,
			URLTemplate: cb.URLTemplate,
			Source:      "custom",
		})
	}

	out := make([]Bang, 0, len(order))
	for _, k := range order {
		out = append(out, byTrigger[k])
	}
	return out
}

func bundledWallpapers() []Wallpaper {
	return []Wallpaper{
		{
			ID:           "tatra-dusk",
			Name:         "Tatra Dusk",
			Source:       "bundled",
			BgURL:        "./scenes/tatra-dusk-bg.svg",
			FgURL:        "./scenes/tatra-dusk-fg.svg",
			FocalDesktop: "50% 62%",
			FocalMobile:  "50% 68%",
			Tone:         "dark",
			ThemeColor:   "#162030",
		},
		{
			ID:           "vistula-fog",
			Name:         "Vistula Fog",
			Source:       "bundled",
			BgURL:        "./scenes/vistula-fog-bg.svg",
			FgURL:        "./scenes/vistula-fog-fg.svg",
			FocalDesktop: "50% 58%",
			FocalMobile:  "50% 64%",
			Tone:         "light",
			ThemeColor:   "#cfd8df",
		},
		{
			ID:           "kazimierz-rooftops",
			Name:         "Kazimierz Rooftops",
			Source:       "bundled",
			BgURL:        "./scenes/kazimierz-rooftops-bg.svg",
			FgURL:        "./scenes/kazimierz-rooftops-fg.svg",
			FocalDesktop: "50% 62%",
			FocalMobile:  "50% 66%",
			Tone:         "dark",
			ThemeColor:   "#231d2d",
		},
		{
			ID:           "nordic-pine",
			Name:         "Nordic Pine",
			Source:       "bundled",
			BgURL:        "./scenes/nordic-pine-bg.svg",
			FgURL:        "./scenes/nordic-pine-fg.svg",
			FocalDesktop: "50% 60%",
			FocalMobile:  "50% 66%",
			Tone:         "dark",
			ThemeColor:   "#1a2a2a",
		},
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
