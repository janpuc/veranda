package api

import (
	"bytes"
	"compress/gzip"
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
	"github.com/janpuc/veranda/internal/discovery"
	"github.com/janpuc/veranda/internal/icons"
	"github.com/janpuc/veranda/internal/plugins"
	"github.com/janpuc/veranda/internal/store"
)

func TestStateETagPrefsAndHistory(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.Server.DataDir = dir
	cfg.Discovery.Demo = true
	cfg.Auth.Mode = "none"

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
	disc := discovery.NewRegistry(cfg, logger, nil)
	iconCache, err := icons.NewCache(dir)
	if err != nil {
		t.Fatalf("icons cache: %v", err)
	}
	plugMgr, err := plugins.NewManager(cfg, logger, nil)
	if err != nil {
		t.Fatalf("plugins manager: %v", err)
	}
	memFS := fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><html></html>")},
	}

	srv := NewServer(cfg, logger, st, authMgr, disc, iconCache, plugMgr, memFS)
	h := srv.Handler()

	// Health check
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 healthz, got %d", rec.Code)
	}

	// Record a visit
	visitBody := []byte(`{"url":"https://github.com","title":"GitHub"}`)
	recVisit := httptest.NewRecorder()
	h.ServeHTTP(recVisit, httptest.NewRequest(http.MethodPost, "/api/history", bytes.NewReader(visitBody)))
	if recVisit.Code != http.StatusNoContent {
		t.Fatalf("expected 204 history record, got %d", recVisit.Code)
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
	if len(state.Apps) == 0 || len(state.History) != 1 || state.History[0].URL != "https://github.com" {
		t.Fatalf("unexpected state apps=%d history=%+v", len(state.Apps), state.History)
	}
	if state.Config.DockMaxPinned != 8 || state.Config.DockRecentCount != 3 {
		t.Fatalf("unexpected dock config: %+v", state.Config)
	}

	// Gzipped state response
	reqGz := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	reqGz.Header.Set("Accept-Encoding", "gzip")
	recGz := httptest.NewRecorder()
	h.ServeHTTP(recGz, reqGz)
	if recGz.Code != http.StatusOK || recGz.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzipped 200 state, got %d encoding=%q", recGz.Code, recGz.Header().Get("Content-Encoding"))
	}
	gzr, err := gzip.NewReader(recGz.Body)
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	var gzState StateResponse
	if err := json.NewDecoder(gzr).Decode(&gzState); err != nil || len(gzState.Apps) == 0 {
		t.Fatalf("decode gzipped state: %v apps=%d", err, len(gzState.Apps))
	}
	_ = gzr.Close()

	// Conditional 304
	req304 := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	h.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 with matching ETag, got %d", rec304.Code)
	}

	// Prefs save with appOverrides and profile
	prefsBody := []byte(`{"profile":"work","wallpaperId":"misty-pines","clockStyle":"editorial","clockDepth":true,"appOverrides":{"demo/plex":{"dock":"exclude","weight":99,"category":"Video"}}}`)
	reqPrefs := httptest.NewRequest(http.MethodPut, "/api/prefs", bytes.NewReader(prefsBody))
	recPrefs := httptest.NewRecorder()
	h.ServeHTTP(recPrefs, reqPrefs)
	if recPrefs.Code != http.StatusOK {
		t.Fatalf("expected 200 prefs save, got %d: %s", recPrefs.Code, recPrefs.Body.String())
	}
	var savedPrefs struct {
		DockRecentCount int `json:"dockRecentCount"`
	}
	if err := json.Unmarshal(recPrefs.Body.Bytes(), &savedPrefs); err != nil {
		t.Fatalf("decode saved prefs: %v", err)
	}
	if savedPrefs.DockRecentCount != -1 {
		t.Fatalf("expected omitted dockRecentCount to default to -1, got %d", savedPrefs.DockRecentCount)
	}

	// Batch history sync + idempotent count merge + clear
	syncBody := []byte(`{"entries":[{"url":"https://github.com","title":"GitHub","host":"github.com","visitCount":42,"lastVisitedAt":"2026-12-23T05:00:00Z"},{"url":"https://news.ycombinator.com","title":"Hacker News","host":"news.ycombinator.com","visitCount":15,"lastVisitedAt":"2026-12-23T04:00:00Z"}]}`)
	recSync := httptest.NewRecorder()
	h.ServeHTTP(recSync, httptest.NewRequest(http.MethodPost, "/api/history/sync", bytes.NewReader(syncBody)))
	if recSync.Code != http.StatusOK {
		t.Fatalf("expected 200 history sync, got %d: %s", recSync.Code, recSync.Body.String())
	}
	var syncResp struct {
		Synced int `json:"synced"`
	}
	if err := json.Unmarshal(recSync.Body.Bytes(), &syncResp); err != nil || syncResp.Synced != 2 {
		t.Fatalf("unexpected sync response: %+v err=%v", syncResp, err)
	}

	// Re-syncing lower visitCount must keep the higher count (idempotent)
	recSync2 := httptest.NewRecorder()
	h.ServeHTTP(recSync2, httptest.NewRequest(http.MethodPost, "/api/history/sync", bytes.NewReader([]byte(`{"entries":[{"url":"https://github.com","title":"GitHub","visitCount":5}]}`))))
	if recSync2.Code != http.StatusOK {
		t.Fatalf("expected 200 second sync, got %d", recSync2.Code)
	}
	histAfter, err := st.ListHistory(context.Background(), "default", 10)
	if err != nil {
		t.Fatalf("list history: %v", err)
	}
	foundGH := false
	for _, entry := range histAfter {
		if entry.URL == "https://github.com" {
			foundGH = true
			if entry.VisitCount != 42 {
				t.Fatalf("expected idempotent visitCount 42, got %d", entry.VisitCount)
			}
		}
	}
	if !foundGH {
		t.Fatalf("expected github.com in synced history")
	}

	recClear := httptest.NewRecorder()
	h.ServeHTTP(recClear, httptest.NewRequest(http.MethodDelete, "/api/history", nil))
	if recClear.Code != http.StatusNoContent {
		t.Fatalf("expected 204 clear history, got %d", recClear.Code)
	}
	histCleared, _ := st.ListHistory(context.Background(), "default", 10)
	if len(histCleared) != 0 {
		t.Fatalf("expected 0 history entries after clear, got %d", len(histCleared))
	}

	// Notes plugin disabled by default
	if state.Config.NotesEnabled {
		t.Fatalf("expected notesEnabled false when no notes plugin configured")
	}
	recNotes := httptest.NewRecorder()
	h.ServeHTTP(recNotes, httptest.NewRequest(http.MethodPost, "/api/notes", bytes.NewReader([]byte(`{"text":"hello"}`))))
	if recNotes.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 on POST /api/notes when notes plugin disabled, got %d", recNotes.Code)
	}
}
