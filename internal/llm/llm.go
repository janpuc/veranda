package llm

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/integrations"
	"github.com/janpuc/veranda/internal/k8s"
)

type AmbientBrief struct {
	Text      string `json:"text"`
	UpdatedAt string `json:"updatedAt"`
}

type MatchResult struct {
	Kind   string `json:"kind"` // "app" | "scene" | "none"
	ID     string `json:"id,omitempty"`
	Reason string `json:"reason,omitempty"`
}

type Client struct {
	cfg    *config.Config
	logger *slog.Logger
	http   *http.Client

	mu       sync.RWMutex
	brief    *AmbientBrief
	onChange func()
}

func NewClient(cfg *config.Config, logger *slog.Logger, onChange func()) *Client {
	return &Client{
		cfg:    cfg,
		logger: logger,
		http: &http.Client{
			Timeout: 30 * time.Second,
		},
		onChange: onChange,
	}
}

func (c *Client) Enabled() bool {
	return c.cfg.LLMEnabled()
}

func (c *Client) AmbientBrief() *AmbientBrief {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.brief == nil {
		return nil
	}
	cp := *c.brief
	return &cp
}

func (c *Client) StartAmbientBrief(ctx context.Context, weatherFn func() *integrations.Weather) {
	if !c.Enabled() || !c.cfg.LLMAmbientBrief {
		return
	}
	go func() {
		// Short delay so initial weather tick finishes first
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Second):
		}
		c.refreshBrief(ctx, weatherFn)

		ticker := time.NewTicker(30 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				c.refreshBrief(ctx, weatherFn)
			}
		}
	}()
}

func (c *Client) refreshBrief(ctx context.Context, weatherFn func() *integrations.Weather) {
	w := weatherFn()
	if w == nil {
		return
	}
	hour := time.Now().Hour()
	partOfDay := "day"
	switch {
	case hour < 5 || hour >= 21:
		partOfDay = "night"
	case hour < 12:
		partOfDay = "morning"
	case hour < 17:
		partOfDay = "afternoon"
	default:
		partOfDay = "evening"
	}
	prompt := fmt.Sprintf(
		"Write one quiet, natural remark (max 9 words) about the current %s conditions (%dC, %s). Do NOT mention the clock time, temperature number, or city name because they are already displayed above. No greeting, no emojis, no semicolons, no em dashes.",
		partOfDay,
		w.TempC,
		w.Condition,
	)
	text, err := c.completeOnce(ctx, "You write ultra-brief ambient status lines.", prompt, 48)
	if err != nil {
		c.logger.Warn("ambient brief generation failed", "error", err)
		return
	}
	text = strings.TrimSpace(strings.Trim(text, `"`))
	if text == "" {
		return
	}
	c.mu.Lock()
	c.brief = &AmbientBrief{
		Text:      text,
		UpdatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	c.mu.Unlock()
	if c.onChange != nil {
		c.onChange()
	}
}

// StreamAsk streams an OpenAI-compatible chat completion as SSE events directly
// to the HTTP response writer.
func (c *Client) StreamAsk(ctx context.Context, query string, w http.ResponseWriter) error {
	if !c.Enabled() {
		return errors.New("llm is not configured")
	}
	reqBody := map[string]any{
		"model": c.cfg.LLMModel,
		"messages": []map[string]string{
			{
				"role":    "system",
				"content": "You are Veranda, a quiet command-bar assistant. Reply in 2 to 4 concise lines with direct facts, conversions, or Linux and Kubernetes one-liners. No preamble, no signoff, no em dashes, no semicolons.",
			},
			{
				"role":    "user",
				"content": query,
			},
		},
		"max_tokens":  220,
		"temperature": 0.2,
		"stream":      true,
	}
	raw, _ := json.Marshal(reqBody)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint(), bytes.NewReader(raw))
	if err != nil {
		return err
	}
	c.applyHeaders(req)

	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("llm upstream status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	flusher, _ := w.(http.Flusher)

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 0, 64*1024), 256*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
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
		delta := chunk.Choices[0].Delta.Content
		if delta == "" {
			continue
		}
		out, _ := json.Marshal(map[string]string{"delta": delta})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", out)
		if flusher != nil {
			flusher.Flush()
		}
	}
	_, _ = fmt.Fprint(w, "data: [DONE]\n\n")
	if flusher != nil {
		flusher.Flush()
	}
	return scanner.Err()
}

// MatchIntent maps a natural-language query to an app or HA scene when fuzzy search misses.
func (c *Client) MatchIntent(ctx context.Context, query string, apps []k8s.App, scenes []integrations.Scene) (MatchResult, error) {
	if !c.Enabled() {
		return MatchResult{Kind: "none"}, nil
	}
	var catalog strings.Builder
	catalog.WriteString("Apps:\n")
	for _, a := range apps {
		fmt.Fprintf(&catalog, "- id=%s | name=%s | group=%s | desc=%s\n", a.ID, a.Name, a.Group, a.Description)
	}
	if len(scenes) > 0 {
		catalog.WriteString("Scenes:\n")
		for _, s := range scenes {
			fmt.Fprintf(&catalog, "- id=%s | name=%s\n", s.ID, s.Name)
		}
	}

	userPrompt := fmt.Sprintf(
		"Match the user query to the single best App or Scene below. Return ONLY compact JSON: {\"kind\":\"app|scene|none\",\"id\":\"...\",\"reason\":\"short reason\"}.\n\nQuery: %s\n\n%s",
		query,
		catalog.String(),
	)
	raw, err := c.completeOnce(ctx, "You match user intent to a homelab service or scene. Output valid JSON only.", userPrompt, 90)
	if err != nil {
		return MatchResult{Kind: "none"}, err
	}
	raw = extractJSONObject(raw)
	var res MatchResult
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return MatchResult{Kind: "none"}, nil
	}
	if res.Kind != "app" && res.Kind != "scene" {
		res.Kind = "none"
	}
	return res, nil
}

func (c *Client) completeOnce(ctx context.Context, system, user string, maxTokens int) (string, error) {
	reqBody := map[string]any{
		"model": c.cfg.LLMModel,
		"messages": []map[string]string{
			{"role": "system", "content": system},
			{"role": "user", "content": user},
		},
		"max_tokens":  maxTokens,
		"temperature": 0.1,
		"stream":      false,
	}
	raw, _ := json.Marshal(reqBody)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint(), bytes.NewReader(raw))
	if err != nil {
		return "", err
	}
	c.applyHeaders(req)

	resp, err := c.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return "", fmt.Errorf("llm status %d", resp.StatusCode)
	}
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return "", err
	}
	if len(parsed.Choices) == 0 {
		return "", errors.New("empty llm response")
	}
	return stripThinkBlock(parsed.Choices[0].Message.Content), nil
}

func (c *Client) endpoint() string {
	base := strings.TrimRight(c.cfg.LLMBaseURL, "/")
	if strings.HasSuffix(base, "/chat/completions") {
		return base
	}
	return base + "/chat/completions"
}

func (c *Client) applyHeaders(req *http.Request) {
	req.Header.Set("Content-Type", "application/json")
	if c.cfg.LLMAPIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.LLMAPIKey)
	}
}

func stripThinkBlock(s string) string {
	if idx := strings.Index(s, "</think>"); idx != -1 {
		s = s[idx+len("</think>"):]
	}
	return strings.TrimSpace(s)
}

func extractJSONObject(s string) string {
	start := strings.IndexByte(s, '{')
	end := strings.LastIndexByte(s, '}')
	if start >= 0 && end > start {
		return s[start : end+1]
	}
	return s
}
