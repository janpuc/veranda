package icons

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	maxIconBytes    = 512 * 1024
	negativeCacheTT = time.Hour
)

var slugCleanRe = regexp.MustCompile(`[^a-z0-9-]+`)

type Cache struct {
	dir    string
	client *http.Client

	mu       sync.Mutex
	inFlight map[string]struct{}
	failedAt map[string]time.Time
	meta     map[string]iconMeta
}

type iconMeta struct {
	ContentType string
	Filename    string
	Fallback    bool
	Name        string
}

func NewCache(dataDir string) (*Cache, error) {
	dir := filepath.Join(dataDir, "icons")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	return &Cache{
		dir: dir,
		client: &http.Client{
			Timeout: 5 * time.Second,
		},
		inFlight: make(map[string]struct{}),
		failedAt: make(map[string]time.Time),
		meta:     make(map[string]iconMeta),
	}, nil
}

// IconURL returns a deterministic local URL (/api/icons/<key>) and triggers
// a background fetch if not yet cached on disk. Never blocks the caller.
func (c *Cache) IconURL(appName, iconSpec, appURL string) string {
	key := cacheKey(appName, iconSpec, appURL)

	c.mu.Lock()
	if _, ok := c.meta[key]; !ok {
		c.meta[key] = iconMeta{Name: appName, Fallback: true}
	}
	if c.existsOnDiskLocked(key) {
		c.mu.Unlock()
		return "/api/icons/" + key
	}
	if ts, failed := c.failedAt[key]; failed && time.Since(ts) < negativeCacheTT {
		c.mu.Unlock()
		return "/api/icons/" + key
	}
	if _, busy := c.inFlight[key]; !busy {
		c.inFlight[key] = struct{}{}
		go c.fetchAndStore(key, appName, iconSpec, appURL)
	}
	c.mu.Unlock()

	return "/api/icons/" + key
}

func (c *Cache) HandleServe(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("id")
	if key == "" || strings.ContainsAny(key, "/\\.") {
		http.NotFound(w, r)
		return
	}

	if path, ct := c.findCachedFile(key); path != "" {
		data, err := os.ReadFile(path)
		if err == nil {
			w.Header().Set("Content-Type", ct)
			w.Header().Set("X-Content-Type-Options", "nosniff")
			if strings.Contains(ct, "svg") {
				w.Header().Set("Content-Security-Policy", "sandbox")
			}
			w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
			_, _ = w.Write(data)
			return
		}
	}

	c.mu.Lock()
	m := c.meta[key]
	c.mu.Unlock()

	name := m.Name
	if name == "" {
		name = key
	}
	svg := renderMonogramSVG(name)
	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox")
	w.Header().Set("Cache-Control", "public, max-age=300")
	_, _ = w.Write([]byte(svg))
}

func (c *Cache) existsOnDiskLocked(key string) bool {
	p, _ := c.findCachedFile(key)
	return p != ""
}

func (c *Cache) findCachedFile(key string) (string, string) {
	candidates := []struct {
		ext string
		ct  string
	}{
		{".svg", "image/svg+xml; charset=utf-8"},
		{".png", "image/png"},
		{".webp", "image/webp"},
		{".ico", "image/x-icon"},
	}
	for _, cand := range candidates {
		p := filepath.Join(c.dir, key+cand.ext)
		if info, err := os.Stat(p); err == nil && info.Size() > 0 {
			return p, cand.ct
		}
	}
	return "", ""
}

func (c *Cache) fetchAndStore(key, appName, iconSpec, appURL string) {
	defer func() {
		c.mu.Lock()
		delete(c.inFlight, key)
		c.mu.Unlock()
	}()

	urls := candidateURLs(appName, iconSpec, appURL)
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()

	for _, target := range urls {
		data, ext, ok := c.download(ctx, target)
		if !ok {
			continue
		}
		tmp := filepath.Join(c.dir, key+ext+".tmp")
		dst := filepath.Join(c.dir, key+ext)
		if err := os.WriteFile(tmp, data, 0o644); err == nil {
			_ = os.Rename(tmp, dst)
			return
		}
	}

	c.mu.Lock()
	c.failedAt[key] = time.Now()
	c.mu.Unlock()
}

func (c *Cache) download(ctx context.Context, rawURL string) ([]byte, string, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, "", false
	}
	req.Header.Set("User-Agent", "Veranda/1.0")
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, "", false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", false
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxIconBytes+1))
	if err != nil || len(data) == 0 || len(data) > maxIconBytes {
		return nil, "", false
	}

	ct := strings.ToLower(resp.Header.Get("Content-Type"))
	trimmed := strings.TrimSpace(string(data))
	switch {
	case strings.Contains(ct, "svg") || strings.HasPrefix(trimmed, "<svg") || (strings.HasPrefix(trimmed, "<?xml") && strings.Contains(trimmed, "<svg")):
		return data, ".svg", true
	case strings.Contains(ct, "png") || strings.HasSuffix(strings.ToLower(rawURL), ".png"):
		return data, ".png", true
	case strings.Contains(ct, "webp") || strings.HasSuffix(strings.ToLower(rawURL), ".webp"):
		return data, ".webp", true
	case strings.Contains(ct, "icon") || strings.HasSuffix(strings.ToLower(rawURL), ".ico"):
		return data, ".ico", true
	default:
		return nil, "", false
	}
}

func candidateURLs(appName, iconSpec, appURL string) []string {
	spec := strings.TrimSpace(iconSpec)
	var out []string

	if strings.HasPrefix(spec, "https://") || strings.HasPrefix(spec, "http://") {
		out = append(out, spec)
	} else if strings.HasPrefix(spec, "si:") {
		slug := slugify(strings.TrimPrefix(spec, "si:"))
		if slug != "" {
			out = append(out, fmt.Sprintf("https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/%s.svg", slug))
		}
	} else {
		slug := slugify(spec)
		if slug == "" {
			slug = slugify(appName)
		}
		if slug != "" {
			out = append(out,
				fmt.Sprintf("https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/%s.svg", slug),
				fmt.Sprintf("https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/%s.svg", slug),
			)
		}
	}

	if parsed, err := url.Parse(appURL); err == nil && parsed.Scheme != "" && parsed.Host != "" {
		base := parsed.Scheme + "://" + parsed.Host
		out = append(out, base+"/favicon.svg", base+"/favicon.ico")
	}
	return out
}

func slugify(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	s = strings.ReplaceAll(s, "_", "-")
	s = strings.ReplaceAll(s, " ", "-")
	s = slugCleanRe.ReplaceAllString(s, "")
	return strings.Trim(s, "-")
}

func cacheKey(appName, iconSpec, appURL string) string {
	h := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(appName)) + "|" + strings.TrimSpace(iconSpec) + "|" + strings.TrimSpace(appURL)))
	return hex.EncodeToString(h[:8])
}

func renderMonogramSVG(name string) string {
	trimmed := strings.TrimSpace(name)
	letter := "V"
	if trimmed != "" {
		for _, r := range trimmed {
			letter = strings.ToUpper(string(r))
			break
		}
	}
	palette := []string{
		"#3b6ea5", "#4c7c6c", "#7c618a", "#9d6a52",
		"#516b8c", "#5d7d5e", "#875c6e", "#6f774d",
	}
	sum := sha256.Sum256([]byte(strings.ToLower(trimmed)))
	bg := palette[int(sum[0])%len(palette)]
	return fmt.Sprintf(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="%s"/><text x="50%%" y="53%%" dominant-baseline="middle" text-anchor="middle" fill="#f8fafc" font-family="system-ui,-apple-system,sans-serif" font-size="30" font-weight="600">%s</text></svg>`,
		bg,
		html.EscapeString(letter),
	)
}
