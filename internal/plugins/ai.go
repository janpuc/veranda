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
	"strings"
	"time"
)

// StreamAIAsk streams an OpenAI-compatible chat completion as SSE events while
// cleanly stripping any reasoning <think>...</think> blocks on the fly.
func (m *Manager) StreamAIAsk(ctx context.Context, query string, w http.ResponseWriter) error {
	cfg := m.cfg.Plugins.AI
	if cfg == nil || strings.TrimSpace(cfg.BaseURL) == "" {
		return errors.New("ai plugin is not configured")
	}
	modelName := cfg.Model
	if modelName == "" {
		modelName = "local/qwen3-1.7b"
	}

	reqBody := map[string]any{
		"model": modelName,
		"messages": []map[string]string{
			{
				"role":    "system",
				"content": "You are Veranda, a concise command-bar assistant. Give a direct answer in 2 to 4 short lines. Use backticks for shell or code one-liners. No greetings, no filler, no em dashes, no semicolons.",
			},
			{
				"role":    "user",
				"content": query,
			},
		},
		"max_tokens":  260,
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

// thinkStripper strips <think>...</think> spans across arbitrary SSE chunk boundaries.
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
				// Keep tail in case </think> splits across chunks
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
			// Hold trailing '<' prefix that could start <think>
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
