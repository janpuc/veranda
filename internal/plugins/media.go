package plugins

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/janpuc/veranda/internal/model"
)

func (m *Manager) refreshMedia(ctx context.Context) {
	cfg := m.cfg.Plugins.Media
	if cfg == nil {
		return
	}
	var active *model.MediaState
	switch strings.ToLower(cfg.Provider) {
	case "home-assistant":
		active = m.fetchHAMedia(ctx, cfg.URL, cfg.Token, cfg.Entities)
	case "plex":
		active = m.fetchPlexMedia(ctx, cfg.URL, cfg.Token)
	case "jellyfin":
		active = m.fetchJellyfinMedia(ctx, cfg.URL, cfg.Token)
	}
	m.mu.Lock()
	m.media = active
	m.mu.Unlock()
	m.notify()
}

func (m *Manager) fetchHAMedia(ctx context.Context, baseURL, token string, entities []string) *model.MediaState {
	base := strings.TrimRight(baseURL, "/")
	for _, entity := range entities {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/states/"+url.PathEscape(entity), nil)
		if err != nil {
			continue
		}
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := m.client.Do(req)
		if err != nil {
			continue
		}
		var st struct {
			State      string `json:"state"`
			Attributes struct {
				MediaTitle  string `json:"media_title"`
				MediaArtist string `json:"media_artist"`
				MediaSeries string `json:"media_series_title"`
				AppName     string `json:"app_name"`
				Friendly    string `json:"friendly_name"`
			} `json:"attributes"`
		}
		err = json.NewDecoder(resp.Body).Decode(&st)
		_ = resp.Body.Close()
		if err != nil || st.State != "playing" || st.Attributes.MediaTitle == "" {
			continue
		}
		sub := st.Attributes.MediaArtist
		if sub == "" {
			sub = st.Attributes.MediaSeries
		}
		app := st.Attributes.AppName
		if app == "" {
			app = st.Attributes.Friendly
		}
		return &model.MediaState{
			Playing:   true,
			Title:     st.Attributes.MediaTitle,
			Subtitle:  sub,
			App:       app,
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
	}
	return nil
}

func (m *Manager) fetchPlexMedia(ctx context.Context, baseURL, token string) *model.MediaState {
	endpoint := strings.TrimRight(baseURL, "/") + "/status/sessions"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("X-Plex-Token", token)
	req.Header.Set("Accept", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}

	var data struct {
		MediaContainer struct {
			Metadata []struct {
				Title            string `json:"title"`
				GrandparentTitle string `json:"grandparentTitle"`
				Player           struct {
					State string `json:"state"`
					Title string `json:"title"`
				} `json:"Player"`
			} `json:"Metadata"`
		} `json:"MediaContainer"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&data); err != nil {
		return nil
	}
	for _, item := range data.MediaContainer.Metadata {
		if item.Player.State != "playing" || item.Title == "" {
			continue
		}
		return &model.MediaState{
			Playing:   true,
			Title:     item.Title,
			Subtitle:  item.GrandparentTitle,
			App:       "Plex",
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
	}
	return nil
}

func (m *Manager) fetchJellyfinMedia(ctx context.Context, baseURL, token string) *model.MediaState {
	endpoint := strings.TrimRight(baseURL, "/") + "/Sessions"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("X-Emby-Token", token)
	req.Header.Set("Accept", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}

	var sessions []struct {
		PlayState struct {
			IsPaused bool `json:"IsPaused"`
		} `json:"PlayState"`
		NowPlayingItem *struct {
			Name       string   `json:"Name"`
			SeriesName string   `json:"SeriesName"`
			Artists    []string `json:"Artists"`
		} `json:"NowPlayingItem"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&sessions); err != nil {
		return nil
	}
	for _, s := range sessions {
		if s.NowPlayingItem == nil || s.PlayState.IsPaused || s.NowPlayingItem.Name == "" {
			continue
		}
		sub := s.NowPlayingItem.SeriesName
		if sub == "" && len(s.NowPlayingItem.Artists) > 0 {
			sub = s.NowPlayingItem.Artists[0]
		}
		return &model.MediaState{
			Playing:   true,
			Title:     s.NowPlayingItem.Name,
			Subtitle:  sub,
			App:       fmt.Sprintf("Jellyfin"),
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
	}
	return nil
}
