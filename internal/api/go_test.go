package api

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/janpuc/veranda/internal/auth"
	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/discovery"
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/model"
	"github.com/janpuc/veranda/internal/plugins"
	"github.com/janpuc/veranda/internal/store"
)

type goTestEnv struct {
	handler       http.Handler
	store         *store.Store
	sessionCookie *http.Cookie
	apiToken      string
	savedURL      *atomic.Value
	suggestDelay  *atomic.Int64
}

func setupGoTestEnv(t *testing.T) *goTestEnv {
	t.Helper()

	var savedURL atomic.Value
	var suggestDelay atomic.Int64

	var upstream *httptest.Server
	upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/.well-known/openid-configuration":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"issuer":                 upstream.URL,
				"authorization_endpoint": upstream.URL + "/authorize",
				"token_endpoint":         upstream.URL + "/token",
				"jwks_uri":               upstream.URL + "/jwks",
			})
		case r.URL.Path == "/autocompleter":
			if d := time.Duration(suggestDelay.Load()); d > 0 {
				select {
				case <-time.After(d):
				case <-r.Context().Done():
					return
				}
			}
			q := r.URL.Query().Get("q")
			_ = json.NewEncoder(w).Encode([]any{q, []string{q + " docs", q + " tutorial"}})
		case r.URL.Path == "/api/v1/bookmarks" && r.Method == http.MethodPost:
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			savedURL.Store(body["url"])
			w.WriteHeader(http.StatusCreated)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(upstream.Close)

	dir := t.TempDir()
	cfg := config.Default()
	cfg.Server.PublicURL = "https://getveranda.dev"
	cfg.Server.DataDir = dir
	cfg.Server.SearchURL = upstream.URL + "/search?q={query}"
	cfg.Discovery.Demo = true
	cfg.Auth.Mode = "oidc"
	cfg.Auth.OIDC.Issuer = upstream.URL
	cfg.Auth.OIDC.ClientID = "veranda-test"
	cfg.Auth.SessionSecret = "0123456789abcdef0123456789abcdef"
	cfg.Plugins.Bookmarks = &config.BookmarksPluginConfig{
		Provider: "karakeep",
		URL:      upstream.URL,
		APIKey:   "kk-secret",
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	ctx := context.Background()
	authMgr, err := auth.New(ctx, cfg, st)
	if err != nil {
		t.Fatalf("auth new: %v", err)
	}

	u := store.User{ID: "u-1", Name: "Tester", Email: "tester@example.com"}
	if err := st.UpsertUser(ctx, u); err != nil {
		t.Fatalf("upsert user: %v", err)
	}
	prefs := store.DefaultPrefs()
	prefs.CustomBangs = []model.CustomBang{
		{Trigger: "docs", Name: "Go Docs", URLTemplate: "https://pkg.go.dev/search?q={query}"},
	}
	prefs.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := st.SavePrefs(ctx, u.ID, prefs); err != nil {
		t.Fatalf("save prefs: %v", err)
	}

	sid, err := st.CreateSession(ctx, u.ID, time.Hour)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	_, apiToken, err := st.CreateAPIToken(ctx, u.ID, "Address bar")
	if err != nil {
		t.Fatalf("create token: %v", err)
	}

	disc := discovery.NewRegistry(cfg, logger, nil)
	iconCache, err := icons.NewCache(dir)
	if err != nil {
		t.Fatalf("icons cache: %v", err)
	}
	plugMgr, err := plugins.NewManager(cfg, logger, nil)
	if err != nil {
		t.Fatalf("plugins manager: %v", err)
	}
	memFS := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><html></html>")}}

	srv := NewServer(cfg, logger, st, authMgr, disc, iconCache, plugMgr, memFS)
	return &goTestEnv{
		handler:       srv.Handler(),
		store:         st,
		sessionCookie: authMgr.SessionCookie(sid),
		apiToken:      apiToken,
		savedURL:      &savedURL,
		suggestDelay:  &suggestDelay,
	}
}

func TestGoRedirectsAndAuthRules(t *testing.T) {
	env := setupGoTestEnv(t)

	rec := httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q=", nil))
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/" {
		t.Fatalf("empty query: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	publicCases := []struct {
		query string
		want  string
	}{
		{"!g kubernetes gateway api", "https://www.google.com/search?q=kubernetes+gateway+api"},
		{"!b weather", "https://www.bing.com/search?q=weather"},
		{"!gmap coffee", "https://www.google.com/maps/search/coffee"},
		{"!gm coffee", "https://www.google.com/maps/search/coffee"},
		{"!y veranda demo", "https://www.youtube.com/results?search_query=veranda+demo"},
		{"!yt veranda demo", "https://www.youtube.com/results?search_query=veranda+demo"},
		{"!wiki golang", "https://en.wikipedia.org/w/index.php?search=golang"},
		{"!gh veranda", "https://github.com/search?q=veranda"},
	}
	for _, tc := range publicCases {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape(tc.query), nil)
		env.handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != tc.want {
			t.Fatalf("public bang %q: got %d -> %q, want %q", tc.query, rec.Code, rec.Header().Get("Location"), tc.want)
		}
	}

	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("golang slices"), nil))
	if rec.Code != http.StatusFound || !strings.HasSuffix(rec.Header().Get("Location"), "/search?q=golang+slices") {
		t.Fatalf("plain query fallback: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!k"), nil))
	if rec.Code != http.StatusFound || strings.Contains(rec.Header().Get("Location"), "keep.example.com") {
		t.Fatalf("private bang leaked without auth: %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	reqCookie := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!k"), nil)
	reqCookie.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqCookie)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "https://keep.example.com" {
		t.Fatalf("private bang with cookie: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	// Open-only app bang with trailing query must not silently drop the query
	reqOpenWithQuery := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!k some query"), nil)
	reqOpenWithQuery.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqOpenWithQuery)
	if rec.Code != http.StatusFound || !strings.Contains(rec.Header().Get("Location"), "/search?q=") {
		t.Fatalf("open-only bang with query should fall back to search, got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	reqTok := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!docs http")+"&token="+url.QueryEscape(env.apiToken), nil)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqTok)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "https://pkg.go.dev/search?q=http" {
		t.Fatalf("custom bang with query token: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	reqAsk := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("? how to rebase a branch"), nil)
	reqAsk.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqAsk)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/?ask=how+to+rebase+a+branch" {
		t.Fatalf("? ask redirect with auth: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	reqAskNoSpace := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("?rebase"), nil)
	reqAskNoSpace.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqAskNoSpace)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/?ask=rebase" {
		t.Fatalf("?ask without space redirect with auth: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	// Private /go with notrack=1 must not record visit in history
	if err := env.store.ClearHistory(context.Background(), "u-go"); err != nil {
		t.Fatalf("clear history: %v", err)
	}
	reqNoTrack := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!k")+"&notrack=1", nil)
	reqNoTrack.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqNoTrack)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "https://keep.example.com" {
		t.Fatalf("notrack redirect: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}
	histNoTrack, err := env.store.ListHistory(context.Background(), "u-go", 10)
	if err != nil || len(histNoTrack) != 0 {
		t.Fatalf("expected 0 visits recorded with notrack=1, got %+v err=%v", histNoTrack, err)
	}

	reqSave := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!save https://example.org/article"), nil)
	reqSave.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqSave)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/?saved=1" {
		t.Fatalf("!save with auth: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}
	if got, _ := env.savedURL.Load().(string); got != "https://example.org/article" {
		t.Fatalf("expected bookmark save URL, got %q", got)
	}
}

func TestGoSuggestAndTimeoutFallback(t *testing.T) {
	env := setupGoTestEnv(t)

	req := httptest.NewRequest(http.MethodGet, "/go/suggest?q=karakeep", nil)
	req.AddCookie(env.sessionCookie)
	rec := httptest.NewRecorder()
	env.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 suggest, got %d", rec.Code)
	}
	var parsed []any
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil || len(parsed) != 2 {
		t.Fatalf("invalid opensearch json: %s", rec.Body.String())
	}
	rawList, ok := parsed[1].([]any)
	if !ok || len(rawList) < 3 || rawList[0] != "!k" {
		t.Fatalf("expected !k first + upstream suggestions, got %v", parsed[1])
	}

	env.suggestDelay.Store(int64(700 * time.Millisecond))
	start := time.Now()
	reqSlow := httptest.NewRequest(http.MethodGet, "/go/suggest?q=grafana&token="+url.QueryEscape(env.apiToken), nil)
	recSlow := httptest.NewRecorder()
	env.handler.ServeHTTP(recSlow, reqSlow)
	if elapsed := time.Since(start); elapsed > 500*time.Millisecond {
		t.Fatalf("suggest took too long (%v)", elapsed)
	}
}

func TestOpenSearchXML(t *testing.T) {
	env := setupGoTestEnv(t)
	rec := httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/opensearch.xml", nil))
	body := rec.Body.String()
	for _, want := range []string{
		"https://getveranda.dev/go?q={searchTerms}",
		"https://getveranda.dev/go/suggest?q={searchTerms}",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("opensearch.xml missing %q:\n%s", want, body)
		}
	}
}
