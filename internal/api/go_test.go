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
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/integrations"
	"github.com/janpuc/veranda/internal/k8s"
	"github.com/janpuc/veranda/internal/llm"
	"github.com/janpuc/veranda/internal/store"
)

type goTestEnv struct {
	handler       http.Handler
	sessionCookie *http.Cookie
	apiToken      string
	savedURL      *atomic.Value
	suggestDelay  *atomic.Int64
}

func setupGoTestEnv(t *testing.T) *goTestEnv {
	t.Helper()

	var savedURL atomic.Value
	var suggestDelay atomic.Int64

	// Mock upstream for OIDC discovery, SearXNG autocompleter, and Karakeep save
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
	cfg := &config.Config{
		PublicURL:       "https://veranda.example.com",
		DataDir:         dir,
		SearchURL:       upstream.URL + "/search?q={query}",
		DiscoverDefault: []string{"httproute", "ingress"},
		K8sDisabled:     true,
		DemoApps:        true,
		AuthDisabled:    false,
		OIDCIssuer:      upstream.URL,
		OIDCClientID:    "veranda-test",
		SessionSecret:   "0123456789abcdef0123456789abcdef",
		KarakeepURL:     upstream.URL,
		KarakeepAPIKey:  "kk-secret",
		NightStartHour:  22,
		NightEndHour:    6,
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
	prefs.CustomBangs = []store.CustomBang{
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

	disc := k8s.NewDiscoverer(cfg, logger, nil)
	iconCache, err := icons.NewCache(dir)
	if err != nil {
		t.Fatalf("icons cache: %v", err)
	}
	intMgr, err := integrations.NewManager(cfg, logger, nil)
	if err != nil {
		t.Fatalf("integrations manager: %v", err)
	}
	llmClient := llm.NewClient(cfg, logger, nil)
	memFS := fstest.MapFS{"index.html": {Data: []byte("<!doctype html><html></html>")}}

	srv := NewServer(cfg, logger, st, authMgr, disc, iconCache, intMgr, llmClient, memFS)
	return &goTestEnv{
		handler:       srv.Handler(),
		sessionCookie: authMgr.SessionCookie(sid),
		apiToken:      apiToken,
		savedURL:      &savedURL,
		suggestDelay:  &suggestDelay,
	}
}

func TestGoRedirectsAndAuthRules(t *testing.T) {
	env := setupGoTestEnv(t)

	// 1. Empty query redirects to /
	rec := httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q=", nil))
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/" {
		t.Fatalf("empty query: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	// 2. Standard public bangs work without authentication
	publicCases := []struct {
		query string
		want  string
	}{
		{"!g kubernetes gateway api", "https://www.google.com/search?q=kubernetes+gateway+api"},
		{"!b weather", "https://www.bing.com/search?q=weather"},
		{"!gmap coffee", "https://www.google.com/maps/search/coffee"},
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

	// 3. Plain query without auth redirects to configured default search engine (SearXNG)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("golang slices"), nil))
	loc := rec.Header().Get("Location")
	if rec.Code != http.StatusFound || !strings.HasSuffix(loc, "/search?q=golang+slices") {
		t.Fatalf("plain query fallback: got %d -> %q", rec.Code, loc)
	}

	// 4. Private app bang and custom bang without auth must NOT redirect to private URL
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!k"), nil))
	if rec.Code != http.StatusFound || strings.Contains(rec.Header().Get("Location"), "karakeep.example.com") {
		t.Fatalf("private bang leaked without auth: %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	// 5. Private app bang with session cookie resolves to cluster app
	reqCookie := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!k"), nil)
	reqCookie.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqCookie)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "https://karakeep.example.com" {
		t.Fatalf("private bang with cookie: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	// 6. Custom bang with ?token= query param resolves cleanly
	reqTok := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!docs http")+"&token="+url.QueryEscape(env.apiToken), nil)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqTok)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "https://pkg.go.dev/search?q=http" {
		t.Fatalf("custom bang with query token: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	// 7. ? LLM query redirects to /?ask=... when authenticated, falls back to search without auth
	reqAsk := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("? how to rebase a branch"), nil)
	reqAsk.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqAsk)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/?ask=how+to+rebase+a+branch" {
		t.Fatalf("? ask redirect with auth: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("? how to rebase a branch"), nil))
	if rec.Code != http.StatusFound || !strings.Contains(rec.Header().Get("Location"), "/search?q=") {
		t.Fatalf("? ask without auth should fall back to search, got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}

	// 8. !save <url> triggers Karakeep only when authenticated
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!save https://example.org/unauth"), nil))
	if env.savedURL.Load() != nil {
		t.Fatalf("unauthenticated !save should not call Karakeep")
	}

	reqSave := httptest.NewRequest(http.MethodGet, "/go?q="+url.QueryEscape("!save https://example.org/article"), nil)
	reqSave.AddCookie(env.sessionCookie)
	rec = httptest.NewRecorder()
	env.handler.ServeHTTP(rec, reqSave)
	if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/?saved=1" {
		t.Fatalf("!save with auth: got %d -> %q", rec.Code, rec.Header().Get("Location"))
	}
	if got, _ := env.savedURL.Load().(string); got != "https://example.org/article" {
		t.Fatalf("expected Karakeep to save article URL, got %q", got)
	}
}

func TestGoSuggestAndTimeoutFallback(t *testing.T) {
	env := setupGoTestEnv(t)

	// 1. Authenticated query surfaces matching cluster app first, followed by SearXNG suggestions
	req := httptest.NewRequest(http.MethodGet, "/go/suggest?q=karakeep", nil)
	req.AddCookie(env.sessionCookie)
	rec := httptest.NewRecorder()
	env.handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 suggest, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/x-suggestions+json") {
		t.Fatalf("unexpected content-type: %q", ct)
	}

	var parsed []any
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil || len(parsed) != 2 {
		t.Fatalf("invalid opensearch json: %s", rec.Body.String())
	}
	if parsed[0] != "karakeep" {
		t.Fatalf("unexpected query echo: %v", parsed[0])
	}
	rawList, ok := parsed[1].([]any)
	if !ok || len(rawList) < 3 {
		t.Fatalf("expected app + upstream suggestions, got %v", parsed[1])
	}
	if rawList[0] != "!k" {
		t.Fatalf("expected private app bang !k first, got %v", rawList)
	}

	// 2. Slow SearXNG upstream times out around 250ms and cleanly returns local matches
	env.suggestDelay.Store(int64(700 * time.Millisecond))
	start := time.Now()
	reqSlow := httptest.NewRequest(http.MethodGet, "/go/suggest?q=grafana&token="+url.QueryEscape(env.apiToken), nil)
	recSlow := httptest.NewRecorder()
	env.handler.ServeHTTP(recSlow, reqSlow)
	elapsed := time.Since(start)

	if recSlow.Code != http.StatusOK {
		t.Fatalf("expected 200 on slow upstream fallback, got %d", recSlow.Code)
	}
	if elapsed > 500*time.Millisecond {
		t.Fatalf("suggest took too long (%v), timeout fallback did not trigger", elapsed)
	}
	var slowParsed []any
	_ = json.Unmarshal(recSlow.Body.Bytes(), &slowParsed)
	slowItems, _ := slowParsed[1].([]any)
	if len(slowItems) == 0 || slowItems[0] != "!gr" {
		t.Fatalf("expected local !gr match on timeout fallback, got %v", slowItems)
	}
}

func TestOpenSearchXML(t *testing.T) {
	env := setupGoTestEnv(t)
	rec := httptest.NewRecorder()
	env.handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/opensearch.xml", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 opensearch.xml, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "application/opensearchdescription+xml") {
		t.Fatalf("unexpected content-type: %q", ct)
	}
	body := rec.Body.String()
	for _, want := range []string{
		"https://veranda.example.com/go?q={searchTerms}",
		"https://veranda.example.com/go/suggest?q={searchTerms}",
		"<ShortName>Veranda</ShortName>",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("opensearch.xml missing %q:\n%s", want, body)
		}
	}
}
