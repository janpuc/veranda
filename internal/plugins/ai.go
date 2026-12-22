package plugins

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/janpuc/veranda/internal/model"
)

type webSnippet struct {
	Title   string
	URL     string
	Host    string
	Content string
}

// StreamAIAsk streams an OpenAI-compatible chat completion grounded in the user's
// homelab apps and live SearXNG web search snippets, stripping <think> blocks on the fly.
func (m *Manager) StreamAIAsk(ctx context.Context, query string, apps []model.App, w http.ResponseWriter) error {
	cfg := m.cfg.Plugins.AI
	if cfg == nil || strings.TrimSpace(cfg.BaseURL) == "" {
		return errors.New("ai plugin is not configured")
	}
	modelName := cfg.Model
	if modelName == "" {
		modelName = "local/qwen3-1.7b"
	}

	// Ground with web search (SearXNG JSON API) before calling the model
	snippets := m.fetchWebSearchContext(ctx, query)
	sources := make([]model.AISource, 0, len(snippets))
	for _, s := range snippets {
		sources = append(sources, model.AISource{Title: s.Title, URL: s.URL, Host: s.Host})
	}

	var sys strings.Builder
	sys.WriteString("You are Veranda, a concise command-bar assistant. Give a direct, factual answer in 2 to 4 short lines. Use backticks for shell or code one-liners. Never invent facts when uncertain. No greetings, no filler, no em dashes, no semicolons.")

	if len(apps) > 0 {
		sys.WriteString("\n\nUser's hosted apps (use this context when asked about any of these services):\n")
		limit := min(40, len(apps))
		for i := 0; i < limit; i++ {
			a := apps[i]
			fmt.Fprintf(&sys, "- %s (%s", a.Name, a.Category)
			if a.Bang != "" {
				fmt.Fprintf(&sys, ", !%s", a.Bang)
			}
			if a.Description != "" {
				fmt.Fprintf(&sys, "): %s (%s)\n", a.Description, a.URL)
			} else {
				fmt.Fprintf(&sys, "): %s\n", a.URL)
			}
		}
	}

	if len(snippets) > 0 {
		sys.WriteString("\nWeb search results (prioritize these facts over memory):\n")
		for i, sn := range snippets {
			fmt.Fprintf(&sys, "%d. %s (%s): %s\n", i+1, sn.Title, sn.Host, sn.Content)
		}
	}

	reqBody := map[string]any{
		"model": modelName,
		"messages": []map[string]string{
			{"role": "system", "content": sys.String()},
			{"role": "user", "content": query},
		},
		"max_tokens":  280,
		"temperature": 0.2,
		"stream":      true,
	}
	raw, _ := json.Marshal(reqBody)

	endpoint := strings.TrimRight(cfg.BaseURL, "/")
	if !strings.HasSuffix(endpoint, "/chat/completions") {
		endpoint += "/chat/completions"
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	}

	aiClient := &http.Client{Timeout: 35 * time.Second}
	resp, err := aiClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("ai upstream status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, _ := w.(http.Flusher)

	if len(sources) > 0 {
		srcJSON, _ := json.Marshal(map[string]any{"sources": sources})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", srcJSON)
		if flusher != nil {
			flusher.Flush()
		}
	}

	filter := &thinkStripper{}
	emit := func(text string) {
		if text == "" {
			return
		}
		out, _ := json.Marshal(map[string]string{"delta": text})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", out)
		if flusher != nil {
			flusher.Flush()
		}
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 256*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			emit(filter.Flush())
			_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
			if flusher != nil {
				flusher.Flush()
			}
			return nil
		}
		var chunk struct {
			Choices []struct {
				Delta struct {
					Content string `json:"content"`
				} `json:"delta"`
			} `json:"choices"`
		}
		if err := json.Unmarshal([]byte(data), &chunk); err != nil || len(chunk.Choices) == 0 {
			continue
		}
		if delta := chunk.Choices[0].Delta.Content; delta != "" {
			emit(filter.Push(delta))
		}
	}

	emit(filter.Flush())
	_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	if flusher != nil {
		flusher.Flush()
	}
	return scanner.Err()
}

func (m *Manager) aiSearchTemplate() string {
	if m.cfg.Plugins.AI != nil && strings.TrimSpace(m.cfg.Plugins.AI.SearchURL) != "" {
		return strings.TrimSpace(m.cfg.Plugins.AI.SearchURL)
	}
	// Auto-derive SearXNG JSON endpoint from server.suggestUrl or server.searchUrl if it looks like SearXNG
	for _, cand := range []string{m.cfg.Server.SuggestURL, m.cfg.Server.SearchURL} {
		u, err := url.Parse(strings.TrimSpace(cand))
		if err != nil || u.Scheme == "" || u.Host == "" {
			continue
		}
		host := strings.ToLower(u.Hostname())
		if host == "www.google.com" || host == "google.com" {
			continue
		}
		p := strings.TrimRight(u.Path, "/")
		if strings.HasSuffix(p, "/autocompleter") {
			base := strings.TrimSuffix(p, "/autocompleter")
			return fmt.Sprintf("%s://%s%s/search?q={query}&format=json", u.Scheme, u.Host, base)
		}
		if strings.HasSuffix(p, "/search") {
			return fmt.Sprintf("%s://%s%s?q={query}&format=json", u.Scheme, u.Host, p)
		}
	}
	return ""
}

func (m *Manager) fetchWebSearchContext(parentCtx context.Context, query string) []webSnippet {
	tmpl := m.aiSearchTemplate()
	if tmpl == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(parentCtx, 2500*time.Millisecond)
	defer cancel()

	endpoint := strings.ReplaceAll(tmpl, "{query}", url.QueryEscape(query))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Veranda/2.0")

	resp, err := m.client.Do(req)
	if err != nil || resp.StatusCode != http.StatusOK {
		if resp != nil {
			_ = resp.Body.Close()
		}
		return nil
	}
	defer resp.Body.Close()

	var parsed struct {
		Results []struct {
			Title   string `json:"title"`
			URL     string `json:"url"`
			Content string `json:"content"`
		} `json:"results"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256*1024)).Decode(&parsed); err != nil {
		return nil
	}

	out := make([]webSnippet, 0, 5)
	seen := make(map[string]struct{})
	for _, r := range parsed.Results {
		if r.URL == "" || r.Title == "" {
			continue
		}
		if _, ok := seen[r.URL]; ok {
			continue
		}
		seen[r.URL] = struct{}{}
		host := ""
		if u, err := url.Parse(r.URL); err == nil {
			host = u.Hostname()
		}
		content := strings.TrimSpace(r.Content)
		if len(content) > 220 {
			content = content[:220]
		}
		out = append(out, webSnippet{
			Title:   strings.TrimSpace(r.Title),
			URL:     r.URL,
			Host:    host,
			Content: content,
		})
		if len(out) >= 4 {
			break
		}
	}
	return out
}

type thinkStripper struct {
	inThink bool
	pending string
	started bool
}

func (t *thinkStripper) Push(chunk string) string {
	t.pending += chunk
	var out strings.Builder

	for len(t.pending) > 0 {
		if t.inThink {
			idx := strings.Index(t.pending, "</think>")
			if idx == -1 {
				if len(t.pending) > 8 {
					t.pending = t.pending[len(t.pending)-8:]
				}
				break
			}
			t.pending = t.pending[idx+len("</think>"):]
			t.inThink = false
			continue
		}

		idx := strings.Index(t.pending, "<think>")
		if idx == -1 {
			if tail := trailingTagPrefix(t.pending, "<think>"); tail > 0 {
				emitPart := t.pending[:len(t.pending)-tail]
				t.pending = t.pending[len(t.pending)-tail:]
				out.WriteString(t.trimLeading(emitPart))
				break
			}
			out.WriteString(t.trimLeading(t.pending))
			t.pending = ""
			break
		}

		if idx > 0 {
			out.WriteString(t.trimLeading(t.pending[:idx]))
		}
		t.pending = t.pending[idx+len("<think>"):]
		t.inThink = true
	}
	return out.String()
}

func (t *thinkStripper) Flush() string {
	if t.inThink || t.pending == "" {
		t.pending = ""
		return ""
	}
	s := t.trimLeading(t.pending)
	t.pending = ""
	return s
}

func (t *thinkStripper) trimLeading(s string) string {
	if t.started {
		return s
	}
	trimmed := strings.TrimLeft(s, " \t\r\n")
	if trimmed != "" {
		t.started = true
	}
	return trimmed
}

func trailingTagPrefix(s, tag string) int {
	maxCheck := min(len(s), len(tag)-1)
	for n := maxCheck; n >= 1; n-- {
		if strings.HasSuffix(s, tag[:n]) {
			return n
		}
	}
	return 0
}
