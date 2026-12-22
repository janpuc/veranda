package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"text/template"

	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/model"
)

func (m *Manager) refreshHAScenes(ctx context.Context) {
	cfg := m.cfg.Plugins.Actions
	if cfg == nil || strings.ToLower(cfg.Provider) != "home-assistant" {
		return
	}
	endpoint := strings.TrimRight(cfg.URL, "/") + "/api/states"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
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

	allow := make(map[string]struct{}, len(cfg.Scenes))
	for _, s := range cfg.Scenes {
		allow[strings.ToLower(s)] = struct{}{}
	}

	var scenes []model.Scene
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
		scenes = append(scenes, model.Scene{ID: st.EntityID, Name: name})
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
	cfg := m.cfg.Plugins.Actions
	if cfg == nil || strings.ToLower(cfg.Provider) != "home-assistant" || cfg.URL == "" || cfg.Token == "" {
		return errors.New("home assistant actions plugin is not configured")
	}
	if !strings.HasPrefix(entityID, "scene.") {
		return errors.New("invalid scene entity id")
	}
	body, _ := json.Marshal(map[string]string{"entity_id": entityID})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(cfg.URL, "/")+"/api/services/scene/turn_on", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+cfg.Token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return fmt.Errorf("ha scene trigger failed (%d)", resp.StatusCode)
	}
	return nil
}

// ExecuteCustomCommand runs a declarative HTTP command defined in veranda.yaml.
func (m *Manager) ExecuteCustomCommand(ctx context.Context, idOrTrigger, query string) (string, error) {
	var target *config.CustomCommandConfig
	needle := strings.ToLower(strings.TrimSpace(idOrTrigger))
	for i := range m.cfg.Plugins.CustomCommands {
		cc := &m.cfg.Plugins.CustomCommands[i]
		cid := cc.ID
		if cid == "" {
			cid = "cmd-" + strings.TrimPrefix(strings.ToLower(cc.Trigger), "!")
		}
		if strings.ToLower(cid) == needle || strings.ToLower(strings.TrimSpace(cc.Trigger)) == needle {
			target = cc
			break
		}
	}
	if target == nil {
		return "", errors.New("custom command not found")
	}

	data := map[string]string{
		"Query":        query,
		"QueryEscaped": url.QueryEscape(query),
	}

	renderedURL, err := renderTemplate(target.URL, data)
	if err != nil {
		return "", fmt.Errorf("render command url: %w", err)
	}
	method := strings.ToUpper(strings.TrimSpace(target.Method))
	if method == "" {
		method = http.MethodPost
	}

	var bodyReader io.Reader
	if target.Body != "" {
		renderedBody, err := renderTemplate(target.Body, data)
		if err != nil {
			return "", fmt.Errorf("render command body: %w", err)
		}
		bodyReader = strings.NewReader(renderedBody)
	}

	req, err := http.NewRequestWithContext(ctx, method, renderedURL, bodyReader)
	if err != nil {
		return "", err
	}
	if target.Body != "" && target.Headers["Content-Type"] == "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range target.Headers {
		req.Header.Set(k, v)
	}

	resp, err := m.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("custom command failed (%d)", resp.StatusCode)
	}

	toast := target.Toast
	if toast == "" {
		toast = target.Name + " completed"
	}
	return toast, nil
}

func (m *Manager) refreshCustomAmbient(ctx context.Context, id string, cfg config.CustomAmbientConfig) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cfg.URL, nil)
	if err != nil {
		return
	}
	for k, v := range cfg.Headers {
		req.Header.Set(k, v)
	}
	resp, err := m.client.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return
	}

	var payload any
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&payload); err != nil {
		return
	}

	if strings.TrimSpace(cfg.ShowWhen) != "" {
		cond, err := renderTemplate(cfg.ShowWhen, payload)
		if err != nil {
			return
		}
		cond = strings.ToLower(strings.TrimSpace(cond))
		if cond == "" || cond == "false" || cond == "0" || cond == "<no value>" {
			m.mu.Lock()
			delete(m.ambientPills, id)
			m.mu.Unlock()
			m.notify()
			return
		}
	}

	text, err := renderTemplate(cfg.Template, payload)
	if err != nil {
		return
	}
	text = strings.TrimSpace(text)
	if text == "" || text == "<no value>" {
		m.mu.Lock()
		delete(m.ambientPills, id)
		m.mu.Unlock()
		m.notify()
		return
	}

	tone := cfg.Tone
	if tone != "warn" {
		tone = "neutral"
	}
	m.mu.Lock()
	m.ambientPills[id] = model.AmbientPill{ID: id, Text: text, Tone: tone}
	m.mu.Unlock()
	m.notify()
}

func renderTemplate(tmpl string, data any) (string, error) {
	t, err := template.New("v").Option("missingkey=zero").Parse(tmpl)
	if err != nil {
		return "", err
	}
	var buf bytes.Buffer
	if err := t.Execute(&buf, data); err != nil {
		return "", err
	}
	return buf.String(), nil
}
