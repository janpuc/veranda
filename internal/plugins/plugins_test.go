package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/model"
)

func TestPluginsCuratedAndDeclarative(t *testing.T) {
	var savedLink string
	var customBody string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/status-page/homelab":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"publicGroupList": []map[string]any{
					{
						"monitorList": []map[string]any{
							{"id": 1, "name": "Grafana", "url": "https://grafana.example.com"},
						},
					},
				},
			})
		case r.URL.Path == "/api/status-page/heartbeat/homelab":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"heartbeatList": map[string]any{
					"1": []map[string]any{{"status": 0}},
				},
			})
		case r.URL.Path == "/api/bookmarks/" && r.Method == http.MethodPost:
			var body map[string]string
			_ = json.NewDecoder(r.Body).Decode(&body)
			savedLink = body["url"]
			w.WriteHeader(http.StatusCreated)
		case r.URL.Path == "/webhook/clip" && r.Method == http.MethodPost:
			b, _ := io.ReadAll(r.Body)
			customBody = string(b)
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/backup.json":
			_ = json.NewEncoder(w).Encode(map[string]any{"state": "failed", "host": "nas"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := config.Default()
	cfg.Server.DataDir = t.TempDir()
	cfg.Plugins.Status = &config.StatusPluginConfig{
		Provider: "uptime-kuma",
		URL:      srv.URL,
		Slug:     "homelab",
	}
	cfg.Plugins.Bookmarks = &config.BookmarksPluginConfig{
		Provider: "linkding",
		URL:      srv.URL,
		APIKey:   "ld-token",
	}
	cfg.Plugins.CustomCommands = []config.CustomCommandConfig{
		{
			ID:      "clip",
			Trigger: "!clip",
			Name:    "Clip",
			Method:  "POST",
			URL:     srv.URL + "/webhook/clip",
			Body:    `{"item":"{{.Query}}"}`,
			Toast:   "Clipped",
		},
	}
	cfg.Plugins.CustomAmbient = []config.CustomAmbientConfig{
		{
			ID:       "backup",
			Name:     "Backup",
			URL:      srv.URL + "/backup.json",
			ShowWhen: `{{ne .state "ok"}}`,
			Template: `Backup {{.state}} on {{.host}}`,
			Tone:     "warn",
		},
	}

	mgr, err := NewManager(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}

	ctx := context.Background()
	mgr.refreshStatus(ctx)
	if st := mgr.StatusFor("https://grafana.example.com", ""); st != "down" {
		t.Fatalf("expected uptime-kuma grafana down, got %s", st)
	}

	if err := mgr.SaveBookmark(ctx, "https://getveranda.dev"); err != nil {
		t.Fatalf("linkding save: %v", err)
	}
	if savedLink != "https://getveranda.dev" {
		t.Fatalf("unexpected savedLink %q", savedLink)
	}

	toast, err := mgr.ExecuteCustomCommand(ctx, "!clip", "hello world")
	if err != nil || toast != "Clipped" || !strings.Contains(customBody, `"hello world"`) {
		t.Fatalf("custom command failed: toast=%q body=%q err=%v", toast, customBody, err)
	}

	mgr.refreshCustomAmbient(ctx, "backup", cfg.Plugins.CustomAmbient[0])
	pills := mgr.AmbientPills()
	if len(pills) != 1 || pills[0].Text != "Backup failed on nas" || pills[0].Tone != "warn" {
		t.Fatalf("unexpected ambient pills: %+v", pills)
	}
}

func TestThinkStripperAcrossChunks(t *testing.T) {
	f := &thinkStripper{}
	chunks := []string{"<thi", "nk>internal", " reasoning</th", "ink>\n\nUse ", "`git rebase -i`."}
	var got strings.Builder
	for _, c := range chunks {
		got.WriteString(f.Push(c))
	}
	got.WriteString(f.Flush())
	if got.String() != "Use `git rebase -i`." {
		t.Fatalf("unexpected stripped output: %q", got.String())
	}
}

func TestGroundedAIAndNotesPlugin(t *testing.T) {
	var seenPrompt string
	var createdNote string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/search":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"results": []map[string]any{
					{
						"title":   "Karakeep self-hosted bookmark app",
						"url":     "https://karakeep.app",
						"content": "Karakeep is a self-hosted bookmark-everything app with AI tagging.",
					},
				},
			})
		case r.URL.Path == "/v1/chat/completions":
			var body struct {
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			for _, m := range body.Messages {
				seenPrompt += m.Content + "\n"
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: {\"choices\":[{\"delta\":{\"content\":\"Karakeep is your bookmark manager.\"}}]}\n\n"))
			_, _ = w.Write([]byte("data: [DONE]\n\n"))
		case r.URL.Path == "/api/v1/bookmarks" && r.Method == http.MethodPost:
			var body struct {
				Type string `json:"type"`
				Text string `json:"text"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			createdNote = body.Text
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":        "note-1",
				"createdAt": "2026-12-22T10:00:00Z",
				"content":   map[string]any{"type": "text", "text": body.Text},
			})
		case r.URL.Path == "/api/v1/bookmarks" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"bookmarks": []map[string]any{
					{
						"id":        "note-1",
						"createdAt": "2026-12-22T10:00:00Z",
						"content":   map[string]any{"type": "text", "text": createdNote},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := config.Default()
	cfg.Server.DataDir = t.TempDir()
	cfg.Plugins.AI = &config.AIPluginConfig{
		BaseURL:   srv.URL + "/v1",
		Model:     "test-small",
		SearchURL: srv.URL + "/search?q={query}&format=json",
	}
	cfg.Plugins.Notes = &config.NotesPluginConfig{
		Provider: "karakeep",
		URL:      srv.URL,
		APIKey:   "kk-token",
	}

	mgr, err := NewManager(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
	if err != nil {
		t.Fatalf("new manager: %v", err)
	}

	apps := []model.App{{ID: "selfhosted/karakeep", Name: "Karakeep", Category: "Knowledge", URL: "https://keep.example.com", Bang: "k"}}
	rec := httptest.NewRecorder()
	if err := mgr.StreamAIAsk(context.Background(), "what is karakeep", apps, rec); err != nil {
		t.Fatalf("stream ai: %v", err)
	}
	out := rec.Body.String()
	if !strings.Contains(seenPrompt, "Karakeep") || !strings.Contains(seenPrompt, "karakeep.app") {
		t.Fatalf("expected app catalog and web search in prompt, got: %s", seenPrompt)
	}
	if !strings.Contains(out, `"sources"`) || !strings.Contains(out, "Karakeep is your bookmark manager.") {
		t.Fatalf("expected sources and delta in SSE output, got: %s", out)
	}

	if err := mgr.CreateNote(context.Background(), "Remember to check backups"); err != nil || createdNote != "Remember to check backups" {
		t.Fatalf("create note failed: created=%q err=%v", createdNote, err)
	}
	notes, err := mgr.ListNotes(context.Background())
	if err != nil || len(notes) != 1 || notes[0].Text != "Remember to check backups" {
		t.Fatalf("list notes failed: notes=%+v err=%v", notes, err)
	}
	_ = bytes.NewBuffer(nil)
}
