package integrations

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/janpuc/veranda/internal/config"
)

func TestGatusAndKarakeepAndHA(t *testing.T) {
	var savedURL string
	var triggeredScene string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/endpoints/statuses":
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"key": "media_plex",
					"results": []map[string]any{
						{"hostname": "plex.example.com", "success": true},
					},
				},
				{
					"key": "obs_grafana",
					"results": []map[string]any{
						{"hostname": "grafana.example.com", "success": false},
						{"hostname": "grafana.example.com", "success": false},
						{"hostname": "grafana.example.com", "success": false},
					},
				},
			})
		case r.URL.Path == "/api/v1/bookmarks" && r.Method == http.MethodPost:
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			savedURL = body["url"]
			w.WriteHeader(http.StatusCreated)
		case r.URL.Path == "/api/services/scene/turn_on" && r.Method == http.MethodPost:
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			triggeredScene = body["entity_id"]
			w.WriteHeader(http.StatusOK)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := &config.Config{
		DataDir:        t.TempDir(),
		GatusURL:       srv.URL,
		KarakeepURL:    srv.URL,
		KarakeepAPIKey: "test-key",
		HAURL:          srv.URL,
		HAToken:        "ha-token",
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	mgr, err := NewManager(cfg, logger, nil)
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}

	ctx := context.Background()
	mgr.refreshGatus(ctx)
	if st := mgr.GatusStatusFor("https://plex.example.com", ""); st != "ok" {
		t.Fatalf("expected plex ok, got %s", st)
	}
	if st := mgr.GatusStatusFor("https://grafana.example.com", ""); st != "down" {
		t.Fatalf("expected grafana down, got %s", st)
	}

	if err := mgr.SaveKarakeepBookmark(ctx, "https://go.dev"); err != nil {
		t.Fatalf("save bookmark: %v", err)
	}
	if savedURL != "https://go.dev" {
		t.Fatalf("expected savedURL https://go.dev, got %q", savedURL)
	}

	if err := mgr.TriggerHAScene(ctx, "scene.evening"); err != nil {
		t.Fatalf("trigger scene: %v", err)
	}
	if triggeredScene != "scene.evening" {
		t.Fatalf("expected triggeredScene scene.evening, got %q", triggeredScene)
	}
}
