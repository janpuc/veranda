package plugins

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/model"
)

type Manager struct {
	cfg      *config.Config
	logger   *slog.Logger
	client   *http.Client
	wallDir  string
	onChange func()

	mu           sync.RWMutex
	weather      *model.Weather
	statuses     map[string]string
	media        *model.MediaState
	scenes       []model.Scene
	wallpapers   []model.Wallpaper
	ambientPills map[string]model.AmbientPill
	folderFiles  map[string]string // id -> absolute path on disk
}

func NewManager(cfg *config.Config, logger *slog.Logger, onChange func()) (*Manager, error) {
	wallDir := filepath.Join(cfg.Server.DataDir, "wallpapers")
	if err := os.MkdirAll(wallDir, 0o755); err != nil {
		return nil, err
	}
	return &Manager{
		cfg:          cfg,
		logger:       logger,
		client:       &http.Client{Timeout: 8 * time.Second},
		wallDir:      wallDir,
		onChange:     onChange,
		statuses:     make(map[string]string),
		ambientPills: make(map[string]model.AmbientPill),
		folderFiles:  make(map[string]string),
	}, nil
}

// Start launches background pollers strictly for plugins configured in veranda.yaml.
func (m *Manager) Start(ctx context.Context) {
	p := m.cfg.Plugins

	if p.Weather != nil && p.Weather.Provider != "" {
		m.logger.Info("plugin enabled", "slot", "weather", "provider", p.Weather.Provider)
		go m.runLoop(ctx, 15*time.Minute, m.refreshWeather)
	}
	if p.Status != nil && p.Status.Provider != "" && p.Status.URL != "" {
		m.logger.Info("plugin enabled", "slot", "status", "provider", p.Status.Provider)
		go m.runLoop(ctx, 60*time.Second, m.refreshStatus)
	}
	if p.Media != nil && p.Media.Provider != "" && p.Media.URL != "" {
		m.logger.Info("plugin enabled", "slot", "media", "provider", p.Media.Provider)
		go m.runLoop(ctx, 20*time.Second, m.refreshMedia)
	}
	if p.Wallpapers != nil && p.Wallpapers.Provider != "" {
		m.logger.Info("plugin enabled", "slot", "wallpapers", "provider", p.Wallpapers.Provider)
		go m.runLoop(ctx, 30*time.Minute, m.refreshWallpapers)
	}
	if p.Actions != nil && p.Actions.Provider == "home-assistant" && p.Actions.URL != "" {
		m.logger.Info("plugin enabled", "slot", "actions", "provider", p.Actions.Provider)
		go m.runLoop(ctx, 5*time.Minute, m.refreshHAScenes)
	}
	for i, amb := range p.CustomAmbient {
		if strings.TrimSpace(amb.URL) == "" || strings.TrimSpace(amb.Template) == "" {
			continue
		}
		id := amb.ID
		if id == "" {
			id = "ambient-" + strings.ToLower(strings.ReplaceAll(amb.Name, " ", "-"))
		}
		if id == "ambient-" {
			id = "ambient-" + string(rune('a'+i))
		}
		interval := 5 * time.Minute
		if d, err := time.ParseDuration(amb.Interval); err == nil && d >= 30*time.Second {
			interval = d
		}
		cfgCopy := amb
		m.logger.Info("plugin enabled", "slot", "customAmbient", "id", id)
		go m.runLoop(ctx, interval, func(c context.Context) {
			m.refreshCustomAmbient(c, id, cfgCopy)
		})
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

func (m *Manager) notify() {
	if m.onChange != nil {
		m.onChange()
	}
}

func (m *Manager) AIEnabled() bool {
	return m.cfg.Plugins.AI != nil && strings.TrimSpace(m.cfg.Plugins.AI.BaseURL) != ""
}

func (m *Manager) BookmarksEnabled() bool {
	b := m.cfg.Plugins.Bookmarks
	return b != nil && b.Provider != "" && b.URL != "" && b.APIKey != ""
}

func (m *Manager) ActionsEnabled() bool {
	a := m.cfg.Plugins.Actions
	return a != nil && a.Provider != "" && a.URL != "" && a.Token != ""
}

func (m *Manager) Weather() *model.Weather {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.weather == nil {
		return nil
	}
	cp := *m.weather
	return &cp
}

func (m *Manager) StatusFor(appURL, statusKey string) string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.statuses) == 0 {
		return "ok"
	}
	if statusKey != "" {
		if st, ok := m.statuses[strings.ToLower(statusKey)]; ok {
			return st
		}
	}
	if u, err := url.Parse(appURL); err == nil && u.Hostname() != "" {
		if st, ok := m.statuses[strings.ToLower(u.Hostname())]; ok {
			return st
		}
	}
	return "ok"
}

func (m *Manager) Media() *model.MediaState {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.media == nil || !m.media.Playing {
		return nil
	}
	cp := *m.media
	return &cp
}

func (m *Manager) Scenes() []model.Scene {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]model.Scene, len(m.scenes))
	copy(out, m.scenes)
	return out
}

func (m *Manager) Wallpapers() []model.Wallpaper {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]model.Wallpaper, len(m.wallpapers))
	copy(out, m.wallpapers)
	return out
}

func (m *Manager) AmbientPills() []model.AmbientPill {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if len(m.ambientPills) == 0 {
		return nil
	}
	out := make([]model.AmbientPill, 0, len(m.ambientPills))
	for _, pill := range m.ambientPills {
		if pill.Text != "" {
			out = append(out, pill)
		}
	}
	return out
}

func (m *Manager) Commands() []model.CommandMeta {
	cmds := make([]model.CommandMeta, 0, len(m.cfg.Plugins.CustomCommands))
	for i, cc := range m.cfg.Plugins.CustomCommands {
		if strings.TrimSpace(cc.Trigger) == "" || strings.TrimSpace(cc.URL) == "" {
			continue
		}
		id := cc.ID
		if id == "" {
			id = "cmd-" + strings.TrimPrefix(strings.ToLower(cc.Trigger), "!")
		}
		if id == "cmd-" {
			id = "cmd-" + string(rune('a'+i))
		}
		cmds = append(cmds, model.CommandMeta{
			ID:          id,
			Trigger:     strings.TrimSpace(cc.Trigger),
			Name:        cc.Name,
			Placeholder: cc.Placeholder,
			Toast:       cc.Toast,
		})
	}
	return cmds
}
