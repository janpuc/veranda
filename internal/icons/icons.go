package icons

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"html"
	"image/png"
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
	negativeCacheTT = 15 * time.Minute
	serveWaitLimit  = 3500 * time.Millisecond
)

var (
	slugCleanRe = regexp.MustCompile(`[^a-z0-9-]+`)
	linkIconRe  = regexp.MustCompile(`(?is)<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]*>`)
	hrefAttrRe  = regexp.MustCompile(`(?i)href=["']([^"']+)["']`)
)

// Common homelab app name aliases mapped to Dashboard Icons / Simple Icons slugs
var slugAliases = map[string][]string{
	"thelounge":         {"thelounge", "the-lounge"},
	"the-lounge":        {"thelounge", "the-lounge"},
	"qbittorrent":       {"qbittorrent"},
	"sabnzbd":           {"sabnzbd"},
	"slskd":             {"slskd"},
	"homeassistant":     {"home-assistant"},
	"home-assistant":    {"home-assistant"},
	"pocketid":          {"pocket-id"},
	"pocket-id":         {"pocket-id"},
	"openwebui":         {"open-webui"},
	"open-webui":        {"open-webui"},
	"argocd":            {"argo-cd", "argocd"},
	"uptimekuma":        {"uptime-kuma"},
	"pihole":            {"pi-hole"},
	"stirlingpdf":       {"stirling-pdf"},
	"adguardhome":       {"adguard-home"},
	"speedtesttracker":  {"speedtest-tracker"},
	"hoarder":           {"karakeep", "hoarder"},
	"karakeep":          {"karakeep"},
	"apple-health":      {"apple-health", "si:apple"},
	"applehealth":       {"apple-health", "si:apple"},
	"audiobookshelf":    {"audiobookshelf"},
	"actualbudget":      {"actual-budget"},
	"actual-budget":     {"actual-budget"},
	"paperlessngx":      {"paperless-ngx"},
	"paperless-ngx":     {"paperless-ngx"},
	"paperless":         {"paperless-ngx"},
	"victoria-logs":     {"victoriametrics"},
	"victorialogs":      {"victoriametrics"},
	"victoria-metrics":  {"victoriametrics"},
	"victoriametrics":   {"victoriametrics"},
	"searxng":           {"searxng"},
	"litellm":           {"litellm"},
	"ollama":            {"ollama"},
	"atuin":             {"atuin"},
	"forgejo":           {"forgejo"},
	"gitea":             {"gitea"},
	"gatus":             {"gatus"},
	"grafana":           {"grafana"},
	"prometheus":        {"prometheus"},
	"immich":            {"immich"},
	"plex":              {"plex"},
	"jellyfin":          {"jellyfin"},
	"sonarr":            {"sonarr"},
	"radarr":            {"radarr"},
	"prowlarr":          {"prowlarr"},
	"bazarr":            {"bazarr"},
	"overseerr":         {"overseerr"},
	"jellyseerr":        {"jellyseerr"},
	"tautulli":          {"tautulli"},
	"navidrome":         {"navidrome"},
	"vaultwarden":       {"vaultwarden"},
	"syncthing":         {"syncthing"},
	"headlamp":          {"headlamp"},
	"unifi":             {"unifi"},
	"mealie":            {"mealie"},
	"freshrss":          {"freshrss"},
	"miniflux":          {"miniflux"},
	"vikunja":           {"vikunja"},
	"n8n":               {"n8n"},
	"qui":               {"qui", "qbittorrent"},
}

type Cache struct {
	dir    string
	client *http.Client

	mu       sync.Mutex
	inFlight map[string]chan struct{}
	failedAt map[string]time.Time
	meta     map[string]iconMeta
}

type iconMeta struct {
	Name     string
	IconSpec string
	AppURL   string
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
		inFlight: make(map[string]chan struct{}),
		failedAt: make(map[string]time.Time),
		meta:     make(map[string]iconMeta),
	}, nil
}

// Prefetch triggers background fetching for an app icon without blocking.
func (c *Cache) Prefetch(appName, iconSpec, appURL string) {
	_ = c.IconURL(appName, iconSpec, appURL)
}

// IconURL returns a local URL (/api/icons/<key>?s=<0|1>) and starts a background
// fetch if not yet cached on disk. The s=1 suffix busts cached fallbacks once ready.
func (c *Cache) IconURL(appName, iconSpec, appURL string) string {
	key := cacheKey(appName, iconSpec, appURL)

	c.mu.Lock()
	c.meta[key] = iconMeta{Name: appName, IconSpec: iconSpec, AppURL: appURL}
	if c.existsOnDiskLocked(key) {
		c.mu.Unlock()
		return "/api/icons/" + key + "?s=1"
	}
	c.ensureFetchLocked(key, appName, iconSpec, appURL)
	c.mu.Unlock()

	return "/api/icons/" + key + "?s=0"
}

func (c *Cache) HandleServe(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("id")
	if key == "" || strings.ContainsAny(key, "/\\.") {
		http.NotFound(w, r)
		return
	}

	if path, ct := c.findCachedFile(key); path != "" {
		c.serveDiskFile(w, path, ct)
		return
	}

	// If a fetch is currently in flight (or can be started from metadata), wait briefly
	// so the browser receives the real icon on the very first load instead of a monogram.
	c.mu.Lock()
	ch := c.inFlight[key]
	m := c.meta[key]
	if ch == nil && m.Name != "" {
		ch = c.ensureFetchLocked(key, m.Name, m.IconSpec, m.AppURL)
	}
	c.mu.Unlock()

	if ch != nil {
		select {
		case <-ch:
		case <-r.Context().Done():
			return
		case <-time.After(serveWaitLimit):
		}
		if path, ct := c.findCachedFile(key); path != "" {
			c.serveDiskFile(w, path, ct)
			return
		}
	}

	name := m.Name
	if name == "" {
		name = key
	}
	svg := renderMonogramSVG(name)
	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "sandbox")
	w.Header().Set("X-Veranda-Icon-Fallback", "1")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(svg))
}

func (c *Cache) HandleFavicon(w http.ResponseWriter, r *http.Request) {
	host := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("host")))
	if host == "" || strings.ContainsAny(host, "/\\@ ") {
		http.NotFound(w, r)
		return
	}
	key := cacheKey("favicon", host, "https://"+host)
	if path, ct := c.findCachedFile(key); path != "" {
		c.serveDiskFile(w, path, ct)
		return
	}

	c.mu.Lock()
	c.meta[key] = iconMeta{Name: host, IconSpec: "https://icons.duckduckgo.com/ip3/" + host + ".ico", AppURL: "https://" + host}
	ch := c.ensureFetchLocked(key, host, "https://icons.duckduckgo.com/ip3/"+host+".ico", "https://"+host)
	c.mu.Unlock()

	if ch != nil {
		select {
		case <-ch:
		case <-r.Context().Done():
			return
		case <-time.After(2 * time.Second):
		}
		if path, ct := c.findCachedFile(key); path != "" {
			c.serveDiskFile(w, path, ct)
			return
		}
	}

	svg := renderMonogramSVG(host)
	w.Header().Set("Content-Type", "image/svg+xml; charset=utf-8")
	w.Header().Set("X-Veranda-Icon-Fallback", "1")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(svg))
}

func (c *Cache) serveDiskFile(w http.ResponseWriter, path, ct string) {
	data, err := os.ReadFile(path)
	if err != nil {
		http.NotFound(w, &http.Request{})
		return
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if strings.Contains(ct, "svg") {
		w.Header().Set("Content-Security-Policy", "sandbox")
	}
	w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
	_, _ = w.Write(data)
}

func (c *Cache) ensureFetchLocked(key, appName, iconSpec, appURL string) chan struct{} {
	if ch, busy := c.inFlight[key]; busy {
		return ch
	}
	if ts, failed := c.failedAt[key]; failed && time.Since(ts) < negativeCacheTT {
		return nil
	}
	ch := make(chan struct{})
	c.inFlight[key] = ch
	go c.fetchAndStore(key, appName, iconSpec, appURL, ch)
	return ch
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

func (c *Cache) fetchAndStore(key, appName, iconSpec, appURL string, done chan struct{}) {
	defer func() {
		c.mu.Lock()
		delete(c.inFlight, key)
		close(done)
		c.mu.Unlock()
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 14*time.Second)
	defer cancel()

	for _, target := range candidateURLs(appName, iconSpec, appURL) {
		data, ext, ok := c.download(ctx, target)
		if !ok {
			continue
		}
		if ext == ".svg" && strings.Contains(target, "simple-icons") {
			data = tintMonochromeSVG(data)
		}
		if c.writeAtomic(key, ext, data) {
			return
		}
	}

	// Last-resort HTML <link rel="icon"> discovery on the target site
	if discovered := c.discoverHTMLIcon(ctx, appURL); discovered != "" {
		if data, ext, ok := c.download(ctx, discovered); ok {
			if c.writeAtomic(key, ext, data) {
				return
			}
		}
	}

	c.mu.Lock()
	c.failedAt[key] = time.Now()
	c.mu.Unlock()
}

func (c *Cache) writeAtomic(key, ext string, data []byte) bool {
	tmp := filepath.Join(c.dir, key+ext+".tmp")
	dst := filepath.Join(c.dir, key+ext)
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return false
	}
	return os.Rename(tmp, dst) == nil
}

func (c *Cache) discoverHTMLIcon(ctx context.Context, rawURL string) string {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return ""
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return ""
	}
	req.Header.Set("User-Agent", "Veranda/1.0")
	resp, err := c.client.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/html") {
		return ""
	}
	// Do not follow icons from an unrelated OIDC login redirect host
	if resp.Request != nil && resp.Request.URL != nil && !strings.EqualFold(resp.Request.URL.Host, u.Host) {
		return ""
	}
	headBytes, err := io.ReadAll(io.LimitReader(resp.Body, 48*1024))
	if err != nil {
		return ""
	}
	matches := linkIconRe.FindAllString(string(headBytes), 6)
	for _, tag := range matches {
		m := hrefAttrRe.FindStringSubmatch(tag)
		if len(m) < 2 {
			continue
		}
		ref, err := url.Parse(strings.TrimSpace(m[1]))
		if err != nil {
			continue
		}
		resolved := u.ResolveReference(ref)
		if resolved.Scheme == "http" || resolved.Scheme == "https" {
			return resolved.String()
		}
	}
	return ""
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
	if strings.Contains(ct, "text/html") {
		return nil, "", false
	}

	trimmed := bytes.TrimSpace(data)
	switch {
	case (bytes.HasPrefix(trimmed, []byte("<svg")) || (bytes.HasPrefix(trimmed, []byte("<?xml")) && bytes.Contains(trimmed, []byte("<svg")))) && bytes.Contains(trimmed, []byte("</svg>")):
		return data, ".svg", true
	case bytes.HasPrefix(data, []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}):
		if _, err := png.DecodeConfig(bytes.NewReader(data)); err == nil {
			return data, ".png", true
		}
		return nil, "", false
	case len(data) >= 32 && bytes.Equal(data[0:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")):
		return data, ".webp", true
	case len(data) >= 64 && bytes.Equal(data[0:4], []byte{0x00, 0x00, 0x01, 0x00}):
		count := binary.LittleEndian.Uint16(data[4:6])
		if count > 0 && count < 64 {
			return data, ".ico", true
		}
		return nil, "", false
	default:
		return nil, "", false
	}
}

func candidateURLs(appName, iconSpec, appURL string) []string {
	spec := strings.TrimSpace(iconSpec)
	var out []string
	seen := make(map[string]struct{})
	add := func(u string) {
		if u == "" {
			return
		}
		if _, ok := seen[u]; ok {
			return
		}
		seen[u] = struct{}{}
		out = append(out, u)
	}

	addSlug := func(slug string) {
		if strings.HasPrefix(slug, "si:") {
			s := slugify(strings.TrimPrefix(slug, "si:"))
			if s != "" {
				add(fmt.Sprintf("https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/%s.svg", s))
			}
			return
		}
		s := slugify(slug)
		if s == "" {
			return
		}
		add(fmt.Sprintf("https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/%s.svg", s))
		add(fmt.Sprintf("https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/%s.png", s))
		add(fmt.Sprintf("https://cdn.jsdelivr.net/npm/simple-icons@latest/icons/%s.svg", s))
	}

	if strings.HasPrefix(spec, "https://") || strings.HasPrefix(spec, "http://") {
		add(spec)
	} else if spec != "" {
		for _, s := range expandSlugs(spec) {
			addSlug(s)
		}
	} else {
		for _, s := range expandSlugs(appName) {
			addSlug(s)
		}
		if u, err := url.Parse(appURL); err == nil && u.Hostname() != "" {
			sub := strings.Split(u.Hostname(), ".")[0]
			for _, s := range expandSlugs(sub) {
				addSlug(s)
			}
		}
	}

	if parsed, err := url.Parse(appURL); err == nil && parsed.Scheme != "" && parsed.Host != "" {
		base := parsed.Scheme + "://" + parsed.Host
		add(base + "/favicon.svg")
		add(base + "/apple-touch-icon.png")
		add(base + "/favicon.png")
		add(base + "/favicon.ico")
	}
	return out
}

func expandSlugs(raw string) []string {
	if strings.HasPrefix(strings.TrimSpace(raw), "si:") {
		return []string{strings.TrimSpace(raw)}
	}
	base := slugify(raw)
	if base == "" {
		return nil
	}
	out := []string{}
	seen := map[string]struct{}{}
	push := func(v string) {
		if v == "" {
			return
		}
		if _, ok := seen[v]; ok {
			return
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}

	if aliases, ok := slugAliases[base]; ok {
		for _, a := range aliases {
			push(a)
		}
	}
	compact := strings.ReplaceAll(base, "-", "")
	if aliases, ok := slugAliases[compact]; ok {
		for _, a := range aliases {
			push(a)
		}
	}
	push(base)
	if compact != base {
		push(compact)
	}
	return out
}

// tintMonochromeSVG ensures Simple Icons SVGs without a fill attribute render clearly on dark glass.
func tintMonochromeSVG(data []byte) []byte {
	s := string(data)
	if strings.Contains(strings.ToLower(s), "fill=") {
		return data
	}
	idx := strings.Index(s, "<svg")
	if idx == -1 {
		return data
	}
	end := strings.Index(s[idx:], ">")
	if end == -1 {
		return data
	}
	pos := idx + end
	return []byte(s[:pos] + ` fill="#eef4fb"` + s[pos:])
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
	// Sleek muted frosted glass badge instead of bright flat color squares
	tints := []string{"#243242", "#263638", "#2d2a3d", "#362b2d", "#27333d", "#2d352e"}
	sum := sha256.Sum256([]byte(strings.ToLower(trimmed)))
	bg := tints[int(sum[0])%len(tints)]
	return fmt.Sprintf(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%%" stop-color="#ffffff" stop-opacity="0.14"/><stop offset="100%%" stop-color="#000000" stop-opacity="0.12"/></linearGradient></defs><rect width="64" height="64" rx="16" fill="%s"/><rect width="64" height="64" rx="16" fill="url(#g)"/><rect x="1" y="1" width="62" height="62" rx="15" fill="none" stroke="#ffffff" stroke-opacity="0.16" stroke-width="1.5"/><text x="50%%" y="53%%" dominant-baseline="middle" text-anchor="middle" fill="#e8eff7" fill-opacity="0.9" font-family="system-ui,-apple-system,sans-serif" font-size="27" font-weight="500">%s</text></svg>`,
		bg,
		html.EscapeString(letter),
	)
}
