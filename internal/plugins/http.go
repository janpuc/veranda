package plugins

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
)

const maxPluginJSONBytes = 2 << 20 // 2 MiB safety cap for upstream JSON responses

func bearerHeader(token string) map[string]string {
	if token == "" {
		return nil
	}
	return map[string]string{"Authorization": "Bearer " + token}
}

func (m *Manager) doJSON(ctx context.Context, method, endpoint string, headers map[string]string, payload any, dst any) error {
	var body io.Reader
	if payload != nil {
		raw, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}

	req, err := http.NewRequestWithContext(ctx, method, endpoint, body)
	if err != nil {
		return err
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if dst != nil {
		req.Header.Set("Accept", "application/json")
	}
	for k, v := range headers {
		if v != "" {
			req.Header.Set(k, v)
		}
	}

	resp, err := m.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("upstream %s %s returned %d", method, endpoint, resp.StatusCode)
	}
	if dst == nil {
		return nil
	}
	return json.NewDecoder(io.LimitReader(resp.Body, maxPluginJSONBytes)).Decode(dst)
}

func (m *Manager) getJSON(ctx context.Context, endpoint string, headers map[string]string, dst any) error {
	return m.doJSON(ctx, http.MethodGet, endpoint, headers, nil, dst)
}

func (m *Manager) postJSON(ctx context.Context, endpoint string, headers map[string]string, payload any, dst any) error {
	return m.doJSON(ctx, http.MethodPost, endpoint, headers, payload, dst)
}
