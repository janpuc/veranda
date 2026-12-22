package plugins

import (
	"context"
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

	var statuses []struct {
		Key     string `json:"key"`
		Results []struct {
			Success  bool   `json:"success"`
			Hostname string `json:"hostname"`
		} `json:"results"`
	}
	if err := m.getJSON(ctx, endpoint, nil, &statuses); err != nil {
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
	escaped := url.PathEscape(slug)

	var pageData struct {
		PublicGroupList []struct {
			MonitorList []struct {
				ID   int    `json:"id"`
				Name string `json:"name"`
				URL  string `json:"url"`
			} `json:"monitorList"`
		} `json:"publicGroupList"`
	}
	if err := m.getJSON(ctx, base+"/api/status-page/"+escaped, nil, &pageData); err != nil {
		return nil, err
	}

	var hbData struct {
		HeartbeatList map[string][]struct {
			Status int `json:"status"` // 1=up, 0=down, 2=pending
		} `json:"heartbeatList"`
	}
	if err := m.getJSON(ctx, base+"/api/status-page/heartbeat/"+escaped, nil, &hbData); err != nil {
		return nil, err
	}

	next := make(map[string]string)
	for _, g := range pageData.PublicGroupList {
		for _, mon := range g.MonitorList {
			beats := hbData.HeartbeatList[strconv.Itoa(mon.ID)]
			if len(beats) == 0 {
				continue
			}
			st := "ok"
			switch beats[len(beats)-1].Status {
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
