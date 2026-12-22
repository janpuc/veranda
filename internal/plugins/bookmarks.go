package plugins

import (
	"context"
	"errors"
	"fmt"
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
		return m.postJSON(ctx, base+"/api/v1/bookmarks", bearerHeader(cfg.APIKey), map[string]string{
			"type": "link",
			"url":  u.String(),
		}, nil)
	case "linkding":
		return m.postJSON(ctx, base+"/api/bookmarks/", map[string]string{"Authorization": "Token " + cfg.APIKey}, map[string]string{
			"url": u.String(),
		}, nil)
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
		if err := m.getJSON(ctx, endpoint, bearerHeader(cfg.APIKey), &parsed); err != nil {
			return nil, err
		}
		out := make([]model.Bookmark, 0, len(parsed.Bookmarks))
		for _, b := range parsed.Bookmarks {
			if b.Content.URL == "" {
				continue
			}
			out = append(out, model.Bookmark{
				ID:    b.ID,
				Title: firstNonEmpty(b.Title, b.Content.Title, b.Content.URL),
				URL:   b.Content.URL,
			})
		}
		return out, nil

	case "linkding":
		endpoint := fmt.Sprintf("%s/api/bookmarks/?q=%s&limit=6", base, url.QueryEscape(query))
		var parsed struct {
			Results []struct {
				ID           int    `json:"id"`
				URL          string `json:"url"`
				Title        string `json:"title"`
				WebsiteTitle string `json:"website_title"`
			} `json:"results"`
		}
		if err := m.getJSON(ctx, endpoint, map[string]string{"Authorization": "Token " + cfg.APIKey}, &parsed); err != nil {
			return nil, err
		}
		out := make([]model.Bookmark, 0, len(parsed.Results))
		for _, r := range parsed.Results {
			if r.URL == "" {
				continue
			}
			out = append(out, model.Bookmark{
				ID:    fmt.Sprintf("%d", r.ID),
				Title: firstNonEmpty(r.Title, r.WebsiteTitle, r.URL),
				URL:   r.URL,
			})
		}
		return out, nil

	default:
		return nil, fmt.Errorf("unsupported bookmarks provider %q", cfg.Provider)
	}
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
