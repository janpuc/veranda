package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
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
	switch strings.ToLower(cfg.Provider) {
	case "karakeep":
		body, _ := json.Marshal(map[string]string{
			"type": "text",
			"text": text,
		})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/v1/bookmarks", bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		req.Header.Set("Content-Type", "application/json")
		resp, err := m.client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 300 {
			return fmt.Errorf("karakeep note failed (%d)", resp.StatusCode)
		}
		return nil

	case "memos":
		body, _ := json.Marshal(map[string]string{"content": text})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/v1/memos", bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		req.Header.Set("Content-Type", "application/json")
		resp, err := m.client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 300 {
			return fmt.Errorf("memos note failed (%d)", resp.StatusCode)
		}
		return nil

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
	switch strings.ToLower(cfg.Provider) {
	case "karakeep":
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/v1/bookmarks?limit=20", nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		resp, err := m.client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("karakeep list status %d", resp.StatusCode)
		}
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
		if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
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
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/v1/memos?pageSize=10", nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
		resp, err := m.client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("memos list status %d", resp.StatusCode)
		}
		var parsed struct {
			Memos []struct {
				Name       string `json:"name"`
				Content    string `json:"content"`
				CreateTime string `json:"createTime"`
			} `json:"memos"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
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
