package plugins

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/janpuc/veranda/internal/model"
)

func (m *Manager) NotesEnabled() bool {
	n := m.cfg.Plugins.Notes
	return n != nil && n.Provider != "" && n.URL != "" && n.APIKey != ""
}

func (m *Manager) NotesProvider() string {
	if !m.NotesEnabled() {
		return ""
	}
	return strings.ToLower(m.cfg.Plugins.Notes.Provider)
}

func (m *Manager) CreateNote(ctx context.Context, text string) error {
	cfg := m.cfg.Plugins.Notes
	if !m.NotesEnabled() {
		return errors.New("notes plugin is not configured")
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("empty note")
	}

	base := strings.TrimRight(cfg.URL, "/")
	headers := bearerHeader(cfg.APIKey)
	switch strings.ToLower(cfg.Provider) {
	case "karakeep":
		return m.postJSON(ctx, base+"/api/v1/bookmarks", headers, map[string]string{
			"type": "text",
			"text": text,
		}, nil)
	case "memos":
		return m.postJSON(ctx, base+"/api/v1/memos", headers, map[string]string{"content": text}, nil)
	default:
		return fmt.Errorf("unsupported notes provider %q", cfg.Provider)
	}
}

func (m *Manager) ListNotes(ctx context.Context) ([]model.NoteItem, error) {
	cfg := m.cfg.Plugins.Notes
	if !m.NotesEnabled() {
		return []model.NoteItem{}, nil
	}

	base := strings.TrimRight(cfg.URL, "/")
	headers := bearerHeader(cfg.APIKey)
	switch strings.ToLower(cfg.Provider) {
	case "karakeep":
		var parsed struct {
			Bookmarks []struct {
				ID        string `json:"id"`
				CreatedAt string `json:"createdAt"`
				Content   struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"bookmarks"`
		}
		if err := m.getJSON(ctx, base+"/api/v1/bookmarks?limit=20", headers, &parsed); err != nil {
			return nil, err
		}
		out := []model.NoteItem{}
		for _, b := range parsed.Bookmarks {
			if b.Content.Type != "text" || strings.TrimSpace(b.Content.Text) == "" {
				continue
			}
			out = append(out, model.NoteItem{ID: b.ID, Text: b.Content.Text, CreatedAt: b.CreatedAt})
			if len(out) >= 10 {
				break
			}
		}
		return out, nil

	case "memos":
		var parsed struct {
			Memos []struct {
				Name       string `json:"name"`
				Content    string `json:"content"`
				CreateTime string `json:"createTime"`
			} `json:"memos"`
		}
		if err := m.getJSON(ctx, base+"/api/v1/memos?pageSize=10", headers, &parsed); err != nil {
			return nil, err
		}
		out := make([]model.NoteItem, 0, len(parsed.Memos))
		for _, mm := range parsed.Memos {
			if strings.TrimSpace(mm.Content) == "" {
				continue
			}
			out = append(out, model.NoteItem{ID: mm.Name, Text: mm.Content, CreatedAt: mm.CreateTime})
		}
		return out, nil

	default:
		return []model.NoteItem{}, nil
	}
}
