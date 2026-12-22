package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/janpuc/veranda/internal/model"
)

func (m *Manager) SaveBookmark(ctx context.Context, rawURL string) error {
	cfg := m.cfg.Plugins.Bookmarks
	if cfg == nil || cfg.URL == "" || cfg.APIKey == "" {
		return errors.New("bookmarks plugin is not configured")
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("invalid url")
	}

	base := strings.TrimRight(cfg.URL, "/")
	switch strings.ToLower(cfg.Provider) {
	case "karakeep":
		body, _ := json.Marshal(map[string]string{"type": "link", "url": u.String()})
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
			return fmt.Errorf("karakeep save failed (%d)", resp.StatusCode)
		}
		return nil

	case "linkding":
		body, _ := json.Marshal(map[string]any{"url": u.String()})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/bookmarks/", bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Token "+cfg.APIKey)
		req.Header.Set("Content-Type", "application/json")
		resp, err := m.client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode >= 300 {
			return fmt.Errorf("linkding save failed (%d)", resp.StatusCode)
		}
		return nil

	default:
		return fmt.Errorf("unsupported bookmarks provider %q", cfg.Provider)
	}
}

func (m *Manager) SearchBookmarks(ctx context.Context, query string) ([]model.Bookmark, error) {
	cfg := m.cfg.Plugins.Bookmarks
	if cfg == nil || cfg.URL == "" || cfg.APIKey == "" {
		return nil, errors.New("bookmarks plugin is not configured")
	}

	base := strings.TrimRight(cfg.URL, "/")
	switch strings.ToLower(cfg.Provider) {
	case "karakeep":
		endpoint := fmt.Sprintf("%s/api/v1/bookmarks/search?q=%s&limit=6", base, url.QueryEscape(query))
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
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
			return nil, fmt.Errorf("karakeep search status %d", resp.StatusCode)
		}
		var parsed struct {
			Bookmarks []struct {
				ID      string `json:"id"`
				Title   string `json:"title"`
				Content struct {
					Title string `json:"title"`
					URL   string `json:"url"`
				} `json:"content"`
			} `json:"bookmarks"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
			return nil, err
		}
		out := make([]model.Bookmark, 0, len(parsed.Bookmarks))
		for _, b := range parsed.Bookmarks {
			if b.Content.URL == "" {
				continue
			}
			title := b.Title
			if title == "" {
				title = b.Content.Title
			}
			if title == "" {
				title = b.Content.URL
			}
			out = append(out, model.Bookmark{ID: b.ID, Title: title, URL: b.Content.URL})
		}
		return out, nil

	case "linkding":
		endpoint := fmt.Sprintf("%s/api/bookmarks/?q=%s&limit=6", base, url.QueryEscape(query))
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Token "+cfg.APIKey)
		resp, err := m.client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("linkding search status %d", resp.StatusCode)
		}
		var parsed struct {
			Results []struct {
				ID           int    `json:"id"`
				URL          string `json:"url"`
				Title        string `json:"title"`
				WebsiteTitle string `json:"website_title"`
			} `json:"results"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
			return nil, err
		}
		out := make([]model.Bookmark, 0, len(parsed.Results))
		for _, r := range parsed.Results {
			if r.URL == "" {
				continue
			}
			title := r.Title
			if title == "" {
				title = r.WebsiteTitle
			}
			if title == "" {
				title = r.URL
			}
			out = append(out, model.Bookmark{ID: fmt.Sprintf("%d", r.ID), Title: title, URL: r.URL})
		}
		return out, nil

	default:
		return nil, fmt.Errorf("unsupported bookmarks provider %q", cfg.Provider)
	}
}
