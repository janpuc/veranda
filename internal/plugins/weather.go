package plugins

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/janpuc/veranda/internal/model"
)

func (m *Manager) refreshWeather(ctx context.Context) {
	cfg := m.cfg.Plugins.Weather
	if cfg == nil {
		return
	}
	var (
		w   *model.Weather
		err error
	)
	switch strings.ToLower(cfg.Provider) {
	case "open-meteo":
		if cfg.Lat != "" && cfg.Lon != "" {
			w, err = m.fetchOpenMeteo(ctx, cfg.Lat, cfg.Lon, cfg.Location)
		}
	case "home-assistant":
		if cfg.URL != "" && cfg.Token != "" && cfg.Entity != "" {
			w, err = m.fetchHAWeather(ctx, cfg.URL, cfg.Token, cfg.Entity, cfg.Location)
		}
	}
	if err != nil {
		m.logger.Warn("weather plugin refresh failed", "provider", cfg.Provider, "error", err)
		return
	}
	if w != nil {
		m.mu.Lock()
		m.weather = w
		m.mu.Unlock()
		m.notify()
	}
}

func (m *Manager) fetchOpenMeteo(ctx context.Context, lat, lon, location string) (*model.Weather, error) {
	endpoint := fmt.Sprintf(
		"https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&current=temperature_2m,apparent_temperature,weather_code,is_day&timezone=auto",
		url.QueryEscape(lat),
		url.QueryEscape(lon),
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
			Temp     float64 `json:"temperature_2m"`
			Apparent float64 `json:"apparent_temperature"`
			Code     int     `json:"weather_code"`
			IsDay    int     `json:"is_day"`
		} `json:"current"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return nil, err
	}
	cond, icon := mapWMOCode(payload.Current.Code, payload.Current.IsDay == 1)
	return &model.Weather{
		TempC:      int(math.Round(payload.Current.Temp)),
		FeelsLikeC: int(math.Round(payload.Current.Apparent)),
		Condition:  cond,
		Icon:       icon,
		Location:   location,
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func (m *Manager) fetchHAWeather(ctx context.Context, baseURL, token, entity, location string) (*model.Weather, error) {
	endpoint := fmt.Sprintf("%s/api/states/%s", strings.TrimRight(baseURL, "/"), url.PathEscape(entity))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+token)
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
	loc := location
	if loc == "" {
		loc = st.Attributes.Friendly
	}
	return &model.Weather{
		TempC:      int(math.Round(st.Attributes.Temperature)),
		FeelsLikeC: int(math.Round(st.Attributes.Temperature)),
		Condition:  humanizeCondition(st.State),
		Icon:       normalizeWeatherIcon(st.State),
		Location:   loc,
		UpdatedAt:  time.Now().UTC().Format(time.RFC3339),
	}, nil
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
