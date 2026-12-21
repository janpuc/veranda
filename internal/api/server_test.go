package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"github.com/janpuc/veranda/internal/auth"
	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/integrations"
	"github.com/janpuc/veranda/internal/k8s"
	"github.com/janpuc/veranda/internal/llm"
	"github.com/janpuc/veranda/internal/store"
)

func TestStateETagAndPrefsAndBangs(t *testing.T) {
	dir := t.TempDir()
	cfg := &config.Config{
		PublicURL:       "http://localhost:8080",
		DataDir:         dir,
		SearchURL:       "https://www.google.com/search?q={query}",
		DiscoverDefault: []string{"httproute", "ingress"},
		K8sDisabled:     true,
		DemoApps:        true,
		AuthDisabled:    true,
		SessionSecret:   "0123456789abcdef0123456789abcdef",
		NightStartHour:  22,
		NightEndHour:    6,
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	st, err := store.Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	authMgr, err := auth.New(context.Background(), cfg, st)
	if err != nil {
		t.Fatalf("auth new: %v", err)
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
	memFS := fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><html></html>")},
	}

	srv := NewServer(cfg, logger, st, authMgr, disc, iconCache, intMgr, llmClient, memFS)
	h := srv.Handler()

	// Health check
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 healthz, got %d", rec.Code)
	}

	// State JSON + ETag
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/state.json", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 state, got %d: %s", rec.Code, rec.Body.String())
	}
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected ETag header")
	}

	var state StateResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &state); err != nil {
		t.Fatalf("decode state: %v", err)
	}
	if len(state.Apps) == 0 {
		t.Fatalf("expected demo apps in state")
	}
	if state.Config.SearchURL != "https://www.google.com/search?q={query}" {
		t.Fatalf("unexpected default search url: %s", state.Config.SearchURL)
	}
	foundBangs := map[string]bool{}
	for _, b := range state.Bangs {
		foundBangs[b.Trigger] = true
	}
	for _, want := range []string{"g", "b", "gmap"} {
		if !foundBangs[want] {
			t.Fatalf("missing required builtin bang %q", want)
		}
	}

	// Conditional 304
	req304 := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	h.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 with matching ETag, got %d", rec304.Code)
	}

	// Prefs save
	prefsBody := []byte(`{"mode":"work","wallpaperId":"nordic-pine","autoNightDim":true,"clock24h":true,"clockVisible":true,"scratchpad":"hello"}`)
	reqPrefs := httptest.NewRequest(http.MethodPut, "/api/prefs", bytes.NewReader(prefsBody))
	recPrefs := httptest.NewRecorder()
	h.ServeHTTP(recPrefs, reqPrefs)
	if recPrefs.Code != http.StatusOK {
		t.Fatalf("expected 200 prefs save, got %d: %s", recPrefs.Code, recPrefs.Body.String())
	}
}
