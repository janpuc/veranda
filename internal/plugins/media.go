package plugins

import (
	"context"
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
	headers := bearerHeader(token)
	for _, entity := range entities {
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
		if err := m.getJSON(ctx, base+"/api/states/"+url.PathEscape(entity), headers, &st); err != nil {
			continue
		}
		if st.State != "playing" || st.Attributes.MediaTitle == "" {
			continue
		}
		return &model.MediaState{
			Playing:   true,
			Title:     st.Attributes.MediaTitle,
			Subtitle:  firstNonEmpty(st.Attributes.MediaArtist, st.Attributes.MediaSeries),
			App:       firstNonEmpty(st.Attributes.AppName, st.Attributes.Friendly),
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
	}
	return nil
}

func (m *Manager) fetchPlexMedia(ctx context.Context, baseURL, token string) *model.MediaState {
	var data struct {
		MediaContainer struct {
			Metadata []struct {
				Title            string `json:"title"`
				GrandparentTitle string `json:"grandparentTitle"`
				Player           struct {
					State string `json:"state"`
				} `json:"Player"`
			} `json:"Metadata"`
		} `json:"MediaContainer"`
	}
	if err := m.getJSON(ctx, strings.TrimRight(baseURL, "/")+"/status/sessions", map[string]string{"X-Plex-Token": token}, &data); err != nil {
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
	if err := m.getJSON(ctx, strings.TrimRight(baseURL, "/")+"/Sessions", map[string]string{"X-Emby-Token": token}, &sessions); err != nil {
		return nil
	}
	for _, s := range sessions {
		if s.NowPlayingItem == nil || s.PlayState.IsPaused || s.NowPlayingItem.Name == "" {
			continue
		}
		artist := ""
		if len(s.NowPlayingItem.Artists) > 0 {
			artist = s.NowPlayingItem.Artists[0]
		}
		return &model.MediaState{
			Playing:   true,
			Title:     s.NowPlayingItem.Name,
			Subtitle:  firstNonEmpty(s.NowPlayingItem.SeriesName, artist),
			App:       "Jellyfin",
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
	}
	return nil
}
