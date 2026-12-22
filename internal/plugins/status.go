package plugins

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

func (m *Manager) refreshStatus(ctx context.Context) {
	cfg := m.cfg.Plugins.Status
	if cfg == nil {
		return
	}
	var (
		next map[string]string
		err  error
	)
	switch strings.ToLower(cfg.Provider) {
	case "gatus":
		next, err = m.fetchGatus(ctx, cfg.URL)
	case "uptime-kuma":
		next, err = m.fetchUptimeKuma(ctx, cfg.URL, cfg.Slug)
	}
	if err != nil {
		m.logger.Warn("status plugin refresh failed", "provider", cfg.Provider, "error", err)
		return
	}
	if next != nil {
		m.mu.Lock()
		m.statuses = next
		m.mu.Unlock()
		m.notify()
	}
}

func (m *Manager) fetchGatus(ctx context.Context, rawURL string) (map[string]string, error) {
	endpoint := strings.TrimRight(rawURL, "/")
	if !strings.Contains(endpoint, "/api/v1/endpoints/statuses") {
		endpoint += "/api/v1/endpoints/statuses"
	}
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
		return nil, fmt.Errorf("gatus status %d", resp.StatusCode)
	}

	var statuses []struct {
		Key     string `json:"key"`
		Results []struct {
			Success  bool   `json:"success"`
			Hostname string `json:"hostname"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&statuses); err != nil {
		return nil, err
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
	return next, nil
}

func (m *Manager) fetchUptimeKuma(ctx context.Context, baseURL, slug string) (map[string]string, error) {
	if slug == "" {
		slug = "default"
	}
	base := strings.TrimRight(baseURL, "/")

	// 1. Fetch monitor metadata (id -> name/url)
	pageReq, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/status-page/"+url.PathEscape(slug), nil)
	if err != nil {
		return nil, err
	}
	pageResp, err := m.client.Do(pageReq)
	if err != nil {
		return nil, err
	}
	defer pageResp.Body.Close()
	if pageResp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("uptime-kuma page status %d", pageResp.StatusCode)
	}
	var pageData struct {
		PublicGroupList []struct {
			MonitorList []struct {
				ID   int    `json:"id"`
				Name string `json:"name"`
				URL  string `json:"url"`
			} `json:"monitorList"`
		} `json:"publicGroupList"`
	}
	if err := json.NewDecoder(pageResp.Body).Decode(&pageData); err != nil {
		return nil, err
	}

	// 2. Fetch latest heartbeats
	hbReq, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/status-page/heartbeat/"+url.PathEscape(slug), nil)
	if err != nil {
		return nil, err
	}
	hbResp, err := m.client.Do(hbReq)
	if err != nil {
		return nil, err
	}
	defer hbResp.Body.Close()
	if hbResp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("uptime-kuma heartbeat status %d", hbResp.StatusCode)
	}
	var hbData struct {
		HeartbeatList map[string][]struct {
			Status int `json:"status"` // 1=up, 0=down, 2=pending
		} `json:"heartbeatList"`
	}
	if err := json.NewDecoder(hbResp.Body).Decode(&hbData); err != nil {
		return nil, err
	}

	next := make(map[string]string)
	for _, g := range pageData.PublicGroupList {
		for _, mon := range g.MonitorList {
			beats := hbData.HeartbeatList[strconv.Itoa(mon.ID)]
			if len(beats) == 0 {
				continue
			}
			last := beats[len(beats)-1].Status
			st := "ok"
			switch last {
			case 0:
				st = "down"
			case 2:
				st = "degraded"
			}
			if mon.Name != "" {
				next[strings.ToLower(mon.Name)] = st
			}
			if u, err := url.Parse(mon.URL); err == nil && u.Hostname() != "" {
				next[strings.ToLower(u.Hostname())] = st
			}
		}
	}
	return next, nil
}
