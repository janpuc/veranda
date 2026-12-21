package integrations

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/janpuc/veranda/internal/config"
)

type Weather struct {
	TempC      int    `json:"tempC"`
	FeelsLikeC int    `json:"feelsLikeC"`
	Condition  string `json:"condition"`
	Icon       string `json:"icon"`
	Location   string `json:"location,omitempty"`
	UpdatedAt  string `json:"updatedAt"`
}

type MediaState struct {
	Playing   bool   `json:"playing"`
	Title     string `json:"title,omitempty"`
	Subtitle  string `json:"subtitle,omitempty"`
	App       string `json:"app,omitempty"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

type Scene struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type ImmichWallpaper struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Source       string `json:"source"`
	BgURL        string `json:"bgUrl"`
	FocalDesktop string `json:"focalDesktop"`
	FocalMobile  string `json:"focalMobile"`
	Tone         string `json:"tone"`
	ThemeColor   string `json:"themeColor"`
}

type Bookmark struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
}

type Manager struct {
	cfg     *config.Config
	logger  *slog.Logger
	client  *http.Client
	wallDir string

	mu               sync.RWMutex
	weather          *Weather
	gatus            map[string]string // hostname or key -> ok|degraded|down
	media            *MediaState
	scenes           []Scene
	immichWallpapers []ImmichWallpaper
	onChange         func()
}

func NewManager(cfg *config.Config, logger *slog.Logger, onChange func()) (*Manager, error) {
	wallDir := filepath.Join(cfg.DataDir, "wallpapers")
	if err := os.MkdirAll(wallDir, 0o755); err != nil {
		return nil, err
	}
	return &Manager{
		cfg:     cfg,
		logger:  logger,
		client:  &http.Client{Timeout: 8 * time.Second},
		wallDir: wallDir,
		gatus:   make(map[string]string),
		onChange: onChange,
	}, nil
}

func (m *Manager) Start(ctx context.Context) {
	if m.cfg.WeatherEnabled() {
		go m.runLoop(ctx, 15*time.Minute, m.refreshWeather)
	}
	if m.cfg.GatusURL != "" {
		go m.runLoop(ctx, 60*time.Second, m.refreshGatus)
	}
	if m.cfg.HAEnabled() {
		if len(m.cfg.HAMediaEntities) > 0 {
			go m.runLoop(ctx, 20*time.Second, m.refreshHAMedia)
		}
		go m.runLoop(ctx, 5*time.Minute, m.refreshHAScenes)
	}
	if m.cfg.ImmichEnabled() {
		go m.runLoop(ctx, 30*time.Minute, m.refreshImmich)
	}
}

func (m *Manager) runLoop(ctx context.Context, interval time.Duration, fn func(context.Context)) {
	fn(ctx)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			fn(ctx)
		}
	}
}

func (m *Manager) Weather() *Weather {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.weather == nil {
		return nil
	}
	cp := *m.weather
	return &cp
}

func (m *Manager) GatusStatusFor(appURL, gatusKey string) string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.gatus) == 0 {
		return "ok"
	}
	if gatusKey != "" {
		if st, ok := m.gatus[strings.ToLower(gatusKey)]; ok {
			return st
		}
	}
	if u, err := url.Parse(appURL); err == nil && u.Hostname() != "" {
		if st, ok := m.gatus[strings.ToLower(u.Hostname())]; ok {
			return st
		}
	}
	return "ok"
}

func (m *Manager) Media() *MediaState {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.media == nil || !m.media.Playing {
		return nil
	}
	cp := *m.media
	return &cp
}

func (m *Manager) Scenes() []Scene {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]Scene, len(m.scenes))
	copy(out, m.scenes)
	return out
}

func (m *Manager) ImmichWallpapers() []ImmichWallpaper {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]ImmichWallpaper, len(m.immichWallpapers))
	copy(out, m.immichWallpapers)
	return out
}

func (m *Manager) notify() {
	if m.onChange != nil {
		m.onChange()
	}
}

// --- Weather (Open-Meteo or Home Assistant) ---

func (m *Manager) refreshWeather(ctx context.Context) {
	var (
		w   *Weather
		err error
	)
	if m.cfg.HAEnabled() && m.cfg.HAWeatherEntity != "" {
		w, err = m.fetchHAWeather(ctx)
	} else if m.cfg.WeatherLat != "" && m.cfg.WeatherLon != "" {
		w, err = m.fetchOpenMeteo(ctx)
	}
	if err != nil {
		m.logger.Warn("weather refresh failed", "error", err)
		return
	}
	if w != nil {
		m.mu.Lock()
		m.weather = w
		m.mu.Unlock()
		m.notify()
	}
}

func (m *Manager) fetchOpenMeteo(ctx context.Context) (*Weather, error) {
	endpoint := fmt.Sprintf(
		"https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&current=temperature_2m,apparent_temperature,weather_code,is_day&timezone=auto",
		url.QueryEscape(m.cfg.WeatherLat),
		url.QueryEscape(m.cfg.WeatherLon),
	)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	resp, err := m.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("open-meteo status %d", resp.StatusCode)
	}
	var payload struct {
		Current struct {
			Temp      float64 `json:"temperature_2m"`
			Apparent  float64 `json:"apparent_temperature"`
			Code      int     `json:"weather_code"`
			IsDay     int     `json:"is_day"`
		} `json:"current"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	cond, icon := mapWMOCode(payload.Current.Code, payload.Current.IsDay == 1)
	return &Weather{
		TempC:      int(math.Round(payload.Current.Temp)),
		FeelsLikeC: int(math.Round(payload.Current.Apparent)),
		Condition:  cond,
		Icon:       icon,
		Location:   m.cfg.WeatherLocation,
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func (m *Manager) fetchHAWeather(ctx context.Context) (*Weather, error) {
	endpoint := fmt.Sprintf("%s/api/states/%s", m.cfg.HAURL, url.PathEscape(m.cfg.HAWeatherEntity))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+m.cfg.HAToken)
	resp, err := m.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("ha weather status %d", resp.StatusCode)
	}
	var st struct {
		State      string `json:"state"`
		Attributes struct {
			Temperature float64 `json:"temperature"`
			Friendly    string  `json:"friendly_name"`
		} `json:"attributes"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&st); err != nil {
		return nil, err
	}
	loc := m.cfg.WeatherLocation
	if loc == "" {
		loc = st.Attributes.Friendly
	}
	return &Weather{
		TempC:      int(math.Round(st.Attributes.Temperature)),
		FeelsLikeC: int(math.Round(st.Attributes.Temperature)),
		Condition:  humanizeCondition(st.State),
		Icon:       normalizeWeatherIcon(st.State),
		Location:   loc,
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
}

// --- Gatus ---

func (m *Manager) refreshGatus(ctx context.Context) {
	endpoint := m.cfg.GatusURL
	if !strings.Contains(endpoint, "/api/v1/endpoints/statuses") {
		endpoint = strings.TrimRight(endpoint, "/") + "/api/v1/endpoints/statuses"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	resp, err := m.client.Do(req)
	if err != nil {
		m.logger.Warn("gatus refresh failed", "error", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return
	}

	var statuses []struct {
		Name    string `json:"name"`
		Group   string `json:"group"`
		Key     string `json:"key"`
		Results []struct {
			Success  bool   `json:"success"`
			Hostname string `json:"hostname"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&statuses); err != nil {
		return
	}

	next := make(map[string]string, len(statuses)*2)
	for _, ep := range statuses {
		if len(ep.Results) == 0 {
			continue
		}
		latest := ep.Results[len(ep.Results)-1]
		state := "ok"
		if !latest.Success {
			failures := 0
			checkCount := min(3, len(ep.Results))
			for i := len(ep.Results) - checkCount; i < len(ep.Results); i++ {
				if !ep.Results[i].Success {
					failures++
				}
			}
			if failures >= checkCount {
				state = "down"
			} else {
				state = "degraded"
			}
		}
		if ep.Key != "" {
			next[strings.ToLower(ep.Key)] = state
		}
		if latest.Hostname != "" {
			next[strings.ToLower(latest.Hostname)] = state
		}
	}

	m.mu.Lock()
	m.gatus = next
	m.mu.Unlock()
	m.notify()
}

// --- Home Assistant Media & Scenes ---

func (m *Manager) refreshHAMedia(ctx context.Context) {
	var active *MediaState
	for _, entity := range m.cfg.HAMediaEntities {
		endpoint := fmt.Sprintf("%s/api/states/%s", m.cfg.HAURL, url.PathEscape(entity))
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			continue
		}
		req.Header.Set("Authorization", "Bearer "+m.cfg.HAToken)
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
		if err != nil || st.State != "playing" {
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
		active = &MediaState{
			Playing:   true,
			Title:     st.Attributes.MediaTitle,
			Subtitle:  sub,
			App:       app,
			UpdatedAt: time.Now().UTC().Format(time.RFC3339),
		}
		break
	}

	m.mu.Lock()
	m.media = active
	m.mu.Unlock()
	m.notify()
}

func (m *Manager) refreshHAScenes(ctx context.Context) {
	endpoint := m.cfg.HAURL + "/api/states"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+m.cfg.HAToken)
	resp, err := m.client.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return
	}

	var states []struct {
		EntityID   string `json:"entity_id"`
		Attributes struct {
			FriendlyName string `json:"friendly_name"`
		} `json:"attributes"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&states); err != nil {
		return
	}

	allow := make(map[string]struct{}, len(m.cfg.HAScenes))
	for _, s := range m.cfg.HAScenes {
		allow[strings.ToLower(s)] = struct{}{}
	}

	var scenes []Scene
	for _, st := range states {
		if !strings.HasPrefix(st.EntityID, "scene.") {
			continue
		}
		if len(allow) > 0 {
			if _, ok := allow[strings.ToLower(st.EntityID)]; !ok {
				continue
			}
		}
		name := st.Attributes.FriendlyName
		if name == "" {
			name = strings.TrimPrefix(st.EntityID, "scene.")
		}
		scenes = append(scenes, Scene{ID: st.EntityID, Name: name})
	}
	sort.Slice(scenes, func(i, j int) bool { return scenes[i].Name < scenes[j].Name })
	if len(scenes) > 30 {
		scenes = scenes[:30]
	}

	m.mu.Lock()
	m.scenes = scenes
	m.mu.Unlock()
	m.notify()
}

func (m *Manager) TriggerHAScene(ctx context.Context, entityID string) error {
	if !m.cfg.HAEnabled() {
		return errors.New("home assistant is not configured")
	}
	if !strings.HasPrefix(entityID, "scene.") {
		return errors.New("invalid scene entity id")
	}
	body, _ := json.Marshal(map[string]string{"entity_id": entityID})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.cfg.HAURL+"/api/services/scene/turn_on", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+m.cfg.HAToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("ha scene trigger failed with status %d", resp.StatusCode)
	}
	return nil
}

// --- Karakeep ---

func (m *Manager) SaveKarakeepBookmark(ctx context.Context, rawURL string) error {
	if !m.cfg.KarakeepEnabled() {
		return errors.New("karakeep is not configured")
	}
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return errors.New("invalid url")
	}
	payload, _ := json.Marshal(map[string]string{
		"type": "link",
		"url":  u.String(),
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.cfg.KarakeepURL+"/api/v1/bookmarks", bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+m.cfg.KarakeepAPIKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("karakeep save failed with status %d", resp.StatusCode)
	}
	return nil
}

func (m *Manager) SearchKarakeep(ctx context.Context, query string) ([]Bookmark, error) {
	if !m.cfg.KarakeepEnabled() {
		return nil, errors.New("karakeep is not configured")
	}
	endpoint := fmt.Sprintf("%s/api/v1/bookmarks/search?q=%s&limit=6", m.cfg.KarakeepURL, url.QueryEscape(query))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+m.cfg.KarakeepAPIKey)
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
	out := make([]Bookmark, 0, len(parsed.Bookmarks))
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
		out = append(out, Bookmark{ID: b.ID, Title: title, URL: b.Content.URL})
	}
	return out, nil
}

// --- Immich Wallpapers ---

func (m *Manager) refreshImmich(ctx context.Context) {
	endpoint := fmt.Sprintf("%s/api/albums/%s", m.cfg.ImmichURL, url.PathEscape(m.cfg.ImmichAlbumID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	req.Header.Set("x-api-key", m.cfg.ImmichAPIKey)
	resp, err := m.client.Do(req)
	if err != nil {
		m.logger.Warn("immich album refresh failed", "error", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return
	}

	var album struct {
		AlbumName string `json:"albumName"`
		Assets    []struct {
			ID               string `json:"id"`
			Type             string `json:"type"`
			OriginalFileName string `json:"originalFileName"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&album); err != nil {
		return
	}

	walls := make([]ImmichWallpaper, 0, min(24, len(album.Assets)))
	for i, a := range album.Assets {
		if a.Type != "IMAGE" && a.Type != "" {
			continue
		}
		if len(walls) >= 24 {
			break
		}
		name := strings.TrimSuffix(a.OriginalFileName, filepath.Ext(a.OriginalFileName))
		if name == "" {
			name = fmt.Sprintf("Photo %d", i+1)
		}
		walls = append(walls, ImmichWallpaper{
			ID:           "immich:" + a.ID,
			Name:         name,
			Source:       "immich",
			BgURL:        "/api/wallpapers/immich/" + a.ID,
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "dark",
			ThemeColor:   "#141a24",
		})
	}

	m.mu.Lock()
	m.immichWallpapers = walls
	m.mu.Unlock()
	m.notify()
}

func (m *Manager) HandleImmichWallpaper(w http.ResponseWriter, r *http.Request) {
	if !m.cfg.ImmichEnabled() {
		http.NotFound(w, r)
		return
	}
	assetID := r.PathValue("id")
	if assetID == "" || strings.ContainsAny(assetID, "/\\.") {
		http.NotFound(w, r)
		return
	}

	cachePath := filepath.Join(m.wallDir, "immich-"+assetID+".jpg")
	if data, err := os.ReadFile(cachePath); err == nil && len(data) > 0 {
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
		_, _ = w.Write(data)
		return
	}

	endpoint := fmt.Sprintf("%s/api/assets/%s/thumbnail?size=preview", m.cfg.ImmichURL, url.PathEscape(assetID))
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, endpoint, nil)
	if err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	req.Header.Set("x-api-key", m.cfg.ImmichAPIKey)
	resp, err := m.client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		http.Error(w, "wallpaper unavailable", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
	if err != nil || len(data) == 0 {
		http.Error(w, "failed reading wallpaper", http.StatusBadGateway)
		return
	}
	_ = os.WriteFile(cachePath, data, 0o644)

	ct := resp.Header.Get("Content-Type")
	if ct == "" {
		ct = "image/jpeg"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
	_, _ = w.Write(data)
}

func mapWMOCode(code int, isDay bool) (string, string) {
	switch code {
	case 0:
		if isDay {
			return "Clear", "sun"
		}
		return "Clear night", "moon"
	case 1, 2:
		if isDay {
			return "Partly cloudy", "partly-cloudy"
		}
		return "Partly cloudy", "moon-cloud"
	case 3:
		return "Overcast", "cloud"
	case 45, 48:
		return "Foggy", "fog"
	case 51, 53, 55, 56, 57:
		return "Drizzle", "rain"
	case 61, 63, 65, 66, 67, 80, 81, 82:
		return "Rain", "rain"
	case 71, 73, 75, 77, 85, 86:
		return "Snow", "snow"
	case 95, 96, 99:
		return "Thunderstorm", "storm"
	default:
		return "Cloudy", "cloud"
	}
}

func humanizeCondition(s string) string {
	s = strings.ReplaceAll(strings.TrimSpace(s), "-", " ")
	s = strings.ReplaceAll(s, "_", " ")
	if s == "" {
		return "Clear"
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func normalizeWeatherIcon(s string) string {
	s = strings.ToLower(s)
	switch {
	case strings.Contains(s, "sunny") || s == "clear":
		return "sun"
	case strings.Contains(s, "clear-night"):
		return "moon"
	case strings.Contains(s, "partly"):
		return "partly-cloudy"
	case strings.Contains(s, "fog"):
		return "fog"
	case strings.Contains(s, "rain") || strings.Contains(s, "pouring"):
		return "rain"
	case strings.Contains(s, "snow"):
		return "snow"
	case strings.Contains(s, "lightning") || strings.Contains(s, "storm"):
		return "storm"
	default:
		return "cloud"
	}
}
