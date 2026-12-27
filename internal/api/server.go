package api

import (
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"log/slog"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/janpuc/veranda/internal/auth"
	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/discovery"
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/model"
	"github.com/janpuc/veranda/internal/plugins"
	"github.com/janpuc/veranda/internal/store"
)

type StateResponse struct {
	Version      int                  `json:"version"`
	GeneratedAt  string               `json:"generatedAt"`
	User         StateUser            `json:"user"`
	Config       StateConfig          `json:"config"`
	Profiles     []model.Profile      `json:"profiles"`
	Apps         []model.App          `json:"apps"`
	Bangs        []model.Bang         `json:"bangs"`
	Commands     []model.CommandMeta  `json:"commands"`
	Weather      *model.Weather       `json:"weather,omitempty"`
	Media        *model.MediaState    `json:"media,omitempty"`
	AmbientPills []model.AmbientPill  `json:"ambientPills,omitempty"`
	Scenes       []model.Scene        `json:"scenes"`
	Wallpapers   []model.Wallpaper    `json:"wallpapers"`
	History      []model.HistoryEntry `json:"history"`
	Prefs        model.Prefs          `json:"prefs"`
}

type StateUser struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	Email         string `json:"email,omitempty"`
	Authenticated bool   `json:"authenticated"`
}

type StateConfig struct {
	SearchURL        string `json:"searchUrl"`
	AuthMode         string `json:"authMode"`
	AIEnabled        bool   `json:"aiEnabled"`
	BookmarksEnabled bool   `json:"bookmarksEnabled"`
	NotesEnabled     bool   `json:"notesEnabled"`
	NotesProvider    string `json:"notesProvider,omitempty"`
	ActionsEnabled   bool   `json:"actionsEnabled"`
	DockMaxPinned    int    `json:"dockMaxPinned"`
	DockRecentCount  int    `json:"dockRecentCount"`
	NightStartHour   int    `json:"nightStartHour"`
	NightEndHour     int    `json:"nightEndHour"`
}

type Metrics struct {
	AppsDiscovered prometheus.Gauge
	StateRequests  prometheus.Counter
	AIAskRequests  prometheus.Counter
}

var gzipPool = sync.Pool{
	New: func() any {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
		return w
	},
}

func writeMaybeGzip(w http.ResponseWriter, r *http.Request, status int, contentType string, data []byte) {
	w.Header().Set("Content-Type", contentType)
	if len(data) >= 512 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Add("Vary", "Accept-Encoding")
		w.WriteHeader(status)
		gz := gzipPool.Get().(*gzip.Writer)
		gz.Reset(w)
		_, _ = gz.Write(data)
		_ = gz.Close()
		gzipPool.Put(gz)
		return
	}
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

type Server struct {
	cfg           *config.Config
	logger        *slog.Logger
	store         *store.Store
	auth          *auth.Manager
	discovery     *discovery.Registry
	icons         *icons.Cache
	plugins       *plugins.Manager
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
	disc *discovery.Registry,
	iconCache *icons.Cache,
	plugMgr *plugins.Manager,
	staticFS fs.FS,
) *Server {
	reg := prometheus.NewRegistry()
	m := &Metrics{
		AppsDiscovered: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "veranda_apps_discovered",
			Help: "Number of discovered services",
		}),
		StateRequests: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "veranda_state_requests_total",
			Help: "Total requests to /api/state.json",
		}),
		AIAskRequests: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "veranda_ai_ask_requests_total",
			Help: "Total requests to /api/ai/ask",
		}),
	}
	reg.MustRegister(m.AppsDiscovered, m.StateRequests, m.AIAskRequests)

	s := &Server{
		cfg:           cfg,
		logger:        logger,
		store:         st,
		auth:          authMgr,
		discovery:     disc,
		icons:         iconCache,
		plugins:       plugMgr,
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

	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.Handle("GET /metrics", promhttp.HandlerFor(s.registry, promhttp.HandlerOpts{}))

	mux.HandleFunc("GET /go", s.handleGo)
	mux.HandleFunc("GET /go/suggest", s.handleGoSuggest)
	mux.HandleFunc("GET /opensearch.xml", s.handleOpenSearch)

	mux.HandleFunc("GET /auth/login", s.auth.HandleLogin)
	mux.HandleFunc("GET /auth/callback", s.auth.HandleCallback)
	mux.HandleFunc("POST /auth/logout", s.auth.HandleLogout)

	mux.Handle("GET /api/state.json", s.auth.RequireAuth(http.HandlerFunc(s.handleState)))
	mux.Handle("PUT /api/prefs", s.auth.RequireAuth(http.HandlerFunc(s.handleSavePrefs)))
	mux.Handle("POST /api/history", s.auth.RequireAuth(http.HandlerFunc(s.handleRecordVisit)))
	mux.Handle("POST /api/history/sync", s.auth.RequireAuth(http.HandlerFunc(s.handleSyncHistory)))
	mux.Handle("DELETE /api/history", s.auth.RequireAuth(http.HandlerFunc(s.handleClearHistory)))

	mux.Handle("GET /api/tokens", s.auth.RequireAuth(http.HandlerFunc(s.handleListTokens)))
	mux.Handle("POST /api/tokens", s.auth.RequireAuth(http.HandlerFunc(s.handleCreateToken)))
	mux.Handle("DELETE /api/tokens/{id}", s.auth.RequireAuth(http.HandlerFunc(s.handleDeleteToken)))

	mux.Handle("POST /api/ai/ask", s.auth.RequireAuth(http.HandlerFunc(s.handleAIAsk)))
	mux.Handle("POST /api/actions/bookmarks/save", s.auth.RequireAuth(http.HandlerFunc(s.handleBookmarkSave)))
	mux.Handle("GET /api/actions/bookmarks/search", s.auth.RequireAuth(http.HandlerFunc(s.handleBookmarkSearch)))
	mux.Handle("GET /api/notes", s.auth.RequireAuth(http.HandlerFunc(s.handleListNotes)))
	mux.Handle("POST /api/notes", s.auth.RequireAuth(http.HandlerFunc(s.handleCreateNote)))
	mux.Handle("POST /api/actions/scene", s.auth.RequireAuth(http.HandlerFunc(s.handleTriggerScene)))
	mux.Handle("POST /api/actions/command", s.auth.RequireAuth(http.HandlerFunc(s.handleCustomCommand)))

	mux.Handle("GET /api/icons/{id}", s.auth.RequireAuth(http.HandlerFunc(s.icons.HandleServe)))
	mux.Handle("GET /api/favicon", s.auth.RequireAuth(http.HandlerFunc(s.icons.HandleFavicon)))
	mux.Handle("GET /api/wallpapers/{provider}/{id}", s.auth.RequireAuth(http.HandlerFunc(s.plugins.HandleServeWallpaper)))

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

	apps := s.resolvedApps(prefs)
	s.metrics.AppsDiscovered.Set(float64(len(apps)))

	bangs := buildBangs(apps, s.cfg.Bangs, prefs.CustomBangs)
	walls := append(bundledWallpapers(), s.plugins.Wallpapers()...)

	history, err := s.store.ListHistory(r.Context(), user.ID, 300)
	if err != nil {
		history = []model.HistoryEntry{}
	}

	state := StateResponse{
		Version: 3,
		User: StateUser{
			ID:            user.ID,
			Name:          user.Name,
			Email:         user.Email,
			Authenticated: true,
		},
		Config: StateConfig{
			SearchURL:        s.cfg.Server.SearchURL,
			AuthMode:         s.cfg.Auth.Mode,
			AIEnabled:        s.plugins.AIEnabled(),
			BookmarksEnabled: s.plugins.BookmarksEnabled(),
			NotesEnabled:     s.plugins.NotesEnabled(),
			NotesProvider:    s.plugins.NotesProvider(),
			ActionsEnabled:   s.plugins.ActionsEnabled(),
			DockMaxPinned:    s.cfg.Dock.MaxPinned,
			DockRecentCount:  s.cfg.Dock.RecentCount,
			NightStartHour:   s.cfg.Server.NightStartHour,
			NightEndHour:     s.cfg.Server.NightEndHour,
		},
		Profiles:     s.cfg.Profiles,
		Apps:         apps,
		Bangs:        bangs,
		Commands:     s.plugins.Commands(),
		Weather:      s.plugins.Weather(),
		Media:        s.plugins.Media(),
		AmbientPills: s.plugins.AmbientPills(),
		Scenes:       s.plugins.Scenes(),
		Wallpapers:   walls,
		History:      history,
		Prefs:        prefs,
	}

	payload, err := json.Marshal(state)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed encoding state")
		return
	}
	sum := sha256.Sum256(payload)
	etag := `"` + hex.EncodeToString(sum[:12]) + `"`

	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, no-cache")
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	writeMaybeGzip(w, r, http.StatusOK, "application/json; charset=utf-8", payload)
}

func (s *Server) resolvedApps(prefs model.Prefs) []model.App {
	apps := s.discovery.Apps()
	for i := range apps {
		if ov, ok := prefs.AppOverrides[apps[i].ID]; ok {
			if ov.Name != "" {
				apps[i].Name = ov.Name
			}
			if ov.Category != "" {
				apps[i].Category = ov.Category
			}
			if ov.Icon != "" {
				apps[i].IconSpec = ov.Icon
			}
			if ov.Bang != "" {
				apps[i].Bang = strings.ToLower(strings.TrimPrefix(ov.Bang, "!"))
			}
			if ov.Dock == "include" || ov.Dock == "exclude" || ov.Dock == "auto" {
				apps[i].Dock = ov.Dock
			}
			if ov.Search == "include" || ov.Search == "exclude" {
				apps[i].Search = ov.Search
			}
			if ov.Weight != nil {
				apps[i].Weight = *ov.Weight
			}
			if len(ov.Profiles) > 0 {
				apps[i].Profiles = ov.Profiles
			}
		}
		apps[i].IconURL = s.icons.IconURL(apps[i].Name, apps[i].IconSpec, apps[i].URL)
		apps[i].Status = s.plugins.StatusFor(apps[i].URL, apps[i].StatusKey)
	}
	return apps
}

func (s *Server) handleSavePrefs(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	incoming := store.DefaultPrefs()
	if err := decodeJSON(r, 256*1024, &incoming); err != nil {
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

func (s *Server) handleRecordVisit(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var entry model.HistoryEntry
	if err := decodeJSON(r, 16*1024, &entry); err != nil || strings.TrimSpace(entry.URL) == "" {
		writeError(w, http.StatusBadRequest, "invalid visit payload")
		return
	}
	if err := s.store.RecordVisit(r.Context(), user.ID, entry); err != nil {
		writeError(w, http.StatusInternalServerError, "failed recording visit")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSyncHistory(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var body struct {
		Entries []model.HistoryEntry `json:"entries"`
	}
	if err := decodeJSON(r, 512*1024, &body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid history sync payload")
		return
	}
	synced, err := s.store.SyncHistory(r.Context(), user.ID, body.Entries)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed syncing history")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"synced": synced})
}

func (s *Server) handleClearHistory(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if err := s.store.ClearHistory(r.Context(), user.ID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed clearing history")
		return
	}
	w.WriteHeader(http.StatusNoContent)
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
	if err := decodeJSON(r, 8*1024, &req); err != nil {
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

func (s *Server) handleAIAsk(w http.ResponseWriter, r *http.Request) {
	if !s.plugins.AIEnabled() {
		writeError(w, http.StatusServiceUnavailable, "ai plugin not configured")
		return
	}
	s.metrics.AIAskRequests.Inc()
	user := auth.UserFromContext(r.Context())
	var req struct {
		Query string `json:"query"`
	}
	if err := decodeJSON(r, 16*1024, &req); err != nil || strings.TrimSpace(req.Query) == "" {
		writeError(w, http.StatusBadRequest, "missing query")
		return
	}
	prefs, _ := s.store.GetPrefs(r.Context(), user.ID)
	apps := s.resolvedApps(prefs)
	if err := s.plugins.StreamAIAsk(r.Context(), strings.TrimSpace(req.Query), apps, w); err != nil {
		s.logger.Warn("ai ask failed", "error", err)
	}
}

func (s *Server) handleBookmarkSave(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL string `json:"url"`
	}
	if err := decodeJSON(r, 8*1024, &req); err != nil || strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "missing url")
		return
	}
	if err := s.plugins.SaveBookmark(r.Context(), req.URL); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"status": "saved"})
}

func (s *Server) handleBookmarkSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" || !s.plugins.BookmarksEnabled() {
		writeJSON(w, http.StatusOK, map[string]any{"bookmarks": []model.Bookmark{}})
		return
	}
	items, err := s.plugins.SearchBookmarks(r.Context(), q)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"bookmarks": items})
}

func (s *Server) handleListNotes(w http.ResponseWriter, r *http.Request) {
	if !s.plugins.NotesEnabled() {
		writeJSON(w, http.StatusOK, map[string]any{"notes": []model.NoteItem{}})
		return
	}
	items, err := s.plugins.ListNotes(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"notes": items})
}

func (s *Server) handleCreateNote(w http.ResponseWriter, r *http.Request) {
	if !s.plugins.NotesEnabled() {
		writeError(w, http.StatusServiceUnavailable, "notes plugin not configured")
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	if err := decodeJSON(r, 32*1024, &req); err != nil || strings.TrimSpace(req.Text) == "" {
		writeError(w, http.StatusBadRequest, "missing text")
		return
	}
	if err := s.plugins.CreateNote(r.Context(), req.Text); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]string{"status": "saved"})
}

func (s *Server) handleTriggerScene(w http.ResponseWriter, r *http.Request) {
	var req struct {
		EntityID string `json:"entityId"`
	}
	if err := decodeJSON(r, 4*1024, &req); err != nil || strings.TrimSpace(req.EntityID) == "" {
		writeError(w, http.StatusBadRequest, "missing entityId")
		return
	}
	if err := s.plugins.TriggerHAScene(r.Context(), strings.TrimSpace(req.EntityID)); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "triggered"})
}

func (s *Server) handleCustomCommand(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string `json:"id"`
		Query string `json:"query"`
	}
	if err := decodeJSON(r, 16*1024, &req); err != nil || strings.TrimSpace(req.ID) == "" {
		writeError(w, http.StatusBadRequest, "missing command id")
		return
	}
	toast, err := s.plugins.ExecuteCustomCommand(r.Context(), req.ID, strings.TrimSpace(req.Query))
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "toast": toast})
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
	case cleanPath == "index.html" || cleanPath == "sw.js" || cleanPath == "manifest.json" || cleanPath == "boot.js":
		w.Header().Set("Cache-Control", "no-cache")
	case strings.HasPrefix(cleanPath, "assets/") || strings.HasPrefix(cleanPath, "scenes/"):
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	default:
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}

	ext := strings.ToLower(path.Ext(cleanPath))
	if (ext == ".js" || ext == ".css" || ext == ".svg" || ext == ".html") && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		if data, err := io.ReadAll(f); err == nil {
			ct := mime.TypeByExtension(ext)
			if ct == "" {
				ct = http.DetectContentType(data)
			}
			writeMaybeGzip(w, r, http.StatusOK, ct, data)
			return
		}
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
		if strings.HasPrefix(origin, "chrome-extension://") ||
			strings.HasPrefix(origin, "moz-extension://") ||
			strings.HasPrefix(origin, "safari-web-extension://") {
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

func buildBangs(apps []model.App, cfgBangs, custom []model.CustomBang) []model.Bang {
	builtins := []model.Bang{
		{Trigger: "g", Name: "Google", URLTemplate: "https://www.google.com/search?q={query}", Source: "builtin"},
		{Trigger: "b", Name: "Bing", URLTemplate: "https://www.bing.com/search?q={query}", Source: "builtin"},
		{Trigger: "gmap", Aliases: []string{"gm", "gmaps"}, Name: "Google Maps", URLTemplate: "https://www.google.com/maps/search/{query}", Source: "builtin"},
		{Trigger: "yt", Aliases: []string{"y"}, Name: "YouTube", URLTemplate: "https://www.youtube.com/results?search_query={query}", Source: "builtin"},
		{Trigger: "gh", Name: "GitHub", URLTemplate: "https://github.com/search?q={query}", Source: "builtin"},
		{Trigger: "w", Aliases: []string{"wiki"}, Name: "Wikipedia", URLTemplate: "https://en.wikipedia.org/w/index.php?search={query}", Source: "builtin"},
		{Trigger: "m", Name: "Apple Maps", URLTemplate: "https://maps.apple.com/?q={query}", Source: "builtin"},
		{Trigger: "r", Aliases: []string{"reddit"}, Name: "Reddit", URLTemplate: "https://www.reddit.com/search/?q={query}", Source: "builtin"},
		{Trigger: "gi", Name: "Google Images", URLTemplate: "https://www.google.com/search?tbm=isch&q={query}", Source: "builtin"},
		{Trigger: "tr", Name: "Google Translate", URLTemplate: "https://translate.google.com/?sl=auto&tl=en&text={query}", Source: "builtin"},
		{Trigger: "ddg", Name: "DuckDuckGo", URLTemplate: "https://duckduckgo.com/?q={query}", Source: "builtin"},
		{Trigger: "so", Name: "Stack Overflow", URLTemplate: "https://stackoverflow.com/search?q={query}", Source: "builtin"},
		{Trigger: "mdn", Name: "MDN Web Docs", URLTemplate: "https://developer.mozilla.org/en-US/search?q={query}", Source: "builtin"},
		{Trigger: "imdb", Name: "IMDb", URLTemplate: "https://www.imdb.com/find/?q={query}", Source: "builtin"},
		{Trigger: "k8s", Name: "Kubernetes Docs", URLTemplate: "https://kubernetes.io/search/?q={query}", Source: "builtin"},
		{Trigger: "arch", Name: "Arch Wiki", URLTemplate: "https://wiki.archlinux.org/index.php?search={query}", Source: "builtin"},
		{Trigger: "npm", Name: "npm", URLTemplate: "https://www.npmjs.com/search?q={query}", Source: "builtin"},
		{Trigger: "pypi", Name: "PyPI", URLTemplate: "https://pypi.org/search/?q={query}", Source: "builtin"},
		{Trigger: "hub", Name: "Docker Hub", URLTemplate: "https://hub.docker.com/search?q={query}", Source: "builtin"},
	}

	byTrigger := make(map[string]model.Bang, len(builtins)+len(apps)+len(cfgBangs)+len(custom))
	order := make([]string, 0, len(builtins)+len(apps)+len(cfgBangs)+len(custom))
	add := func(b model.Bang) {
		t := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(b.Trigger), "!"))
		if t == "" || strings.TrimSpace(b.URLTemplate) == "" {
			return
		}
		b.Trigger = t
		b.Searchable = strings.Contains(b.URLTemplate, "{query}")
		if _, exists := byTrigger[t]; !exists {
			order = append(order, t)
		}
		byTrigger[t] = b
	}

	for _, b := range builtins {
		add(b)
	}
	for _, a := range apps {
		if a.Bang != "" && a.Search != "exclude" {
			tmpl := a.URL
			openURL := a.URL
			if strings.TrimSpace(a.SearchURL) != "" {
				tmpl = strings.TrimSpace(a.SearchURL)
			}
			add(model.Bang{
				Trigger:     a.Bang,
				Name:        a.Name,
				URLTemplate: tmpl,
				OpenURL:     openURL,
				IconURL:     a.IconURL,
				AppID:       a.ID,
				Source:      "app",
			})
		}
	}
	for _, cb := range cfgBangs {
		add(model.Bang{Trigger: cb.Trigger, Name: cb.Name, URLTemplate: cb.URLTemplate, Source: "config"})
	}
	for _, cb := range custom {
		add(model.Bang{Trigger: cb.Trigger, Name: cb.Name, URLTemplate: cb.URLTemplate, Source: "custom"})
	}

	out := make([]model.Bang, 0, len(order))
	for _, k := range order {
		out = append(out, byTrigger[k])
	}
	return out
}

func bundledWallpapers() []model.Wallpaper {
	return []model.Wallpaper{
		{
			ID:           "alpine-dusk",
			Name:         "Alpine Dusk",
			Source:       "bundled",
			BgURL:        "./scenes/alpine-dusk-bg.webp",
			FgURL:        "./scenes/alpine-dusk-fg.webp",
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "dark",
			ThemeColor:   "#101a28",
			AnchorY:      0.425,
			ClockHeight:  0.21,
		},
		{
			ID:           "misty-pines",
			Name:         "Misty Pines",
			Source:       "bundled",
			BgURL:        "./scenes/misty-pines-bg.webp",
			FgURL:        "./scenes/misty-pines-fg.webp",
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "light",
			ThemeColor:   "#c7d2cf",
			AnchorY:      0.425,
			ClockHeight:  0.21,
		},
		{
			ID:           "morning-ridge",
			Name:         "Morning Ridge",
			Source:       "bundled",
			BgURL:        "./scenes/morning-ridge-bg.webp",
			FgURL:        "./scenes/morning-ridge-fg.webp",
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "light",
			ThemeColor:   "#d4dde4",
			AnchorY:      0.440,
			ClockHeight:  0.21,
		},
		{
			ID:           "coastal-twilight",
			Name:         "Coastal Twilight",
			Source:       "bundled",
			BgURL:        "./scenes/coastal-twilight-bg.webp",
			FgURL:        "./scenes/coastal-twilight-fg.webp",
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "dark",
			ThemeColor:   "#1c1a28",
			AnchorY:      0.385,
			ClockHeight:  0.21,
		},
		{
			ID:           "golden-mesa",
			Name:         "Golden Mesa",
			Source:       "bundled",
			BgURL:        "./scenes/golden-mesa-bg.webp",
			FgURL:        "./scenes/golden-mesa-fg.webp",
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "dark",
			ThemeColor:   "#24191e",
			AnchorY:      0.425,
			ClockHeight:  0.21,
		},
	}
}

func decodeJSON(r *http.Request, limit int64, dst any) error {
	return json.NewDecoder(io.LimitReader(r.Body, limit)).Decode(dst)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
