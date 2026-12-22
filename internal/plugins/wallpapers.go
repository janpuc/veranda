package plugins

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/janpuc/veranda/internal/model"
)

func (m *Manager) refreshWallpapers(ctx context.Context) {
	cfg := m.cfg.Plugins.Wallpapers
	if cfg == nil {
		return
	}
	switch strings.ToLower(cfg.Provider) {
	case "immich":
		m.refreshImmichWallpapers(ctx, cfg.URL, cfg.APIKey, cfg.AlbumID)
	case "folder":
		m.refreshFolderWallpapers(cfg.Dir)
	}
}

func (m *Manager) refreshImmichWallpapers(ctx context.Context, baseURL, apiKey, albumID string) {
	if baseURL == "" || apiKey == "" || albumID == "" {
		return
	}
	endpoint := fmt.Sprintf("%s/api/albums/%s", strings.TrimRight(baseURL, "/"), url.PathEscape(albumID))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return
	}
	req.Header.Set("x-api-key", apiKey)
	resp, err := m.client.Do(req)
	if err != nil {
		m.logger.Warn("immich wallpaper refresh failed", "error", err)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return
	}

	var album struct {
		Assets []struct {
			ID               string `json:"id"`
			Type             string `json:"type"`
			OriginalFileName string `json:"originalFileName"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&album); err != nil {
		return
	}

	walls := make([]model.Wallpaper, 0, min(24, len(album.Assets)))
	for i, a := range album.Assets {
		if a.Type != "IMAGE" && a.Type != "" {
			continue
		}
		if len(walls) >= 24 {
			break
		}
		name := strings.TrimSuffix(a.OriginalFileName, filepath.Ext(a.OriginalFileName))
		if name == "" {
			name = fmt.Sprintf("Photo %d", i+1)
		}
		walls = append(walls, model.Wallpaper{
			ID:           "immich:" + a.ID,
			Name:         name,
			Source:       "immich",
			BgURL:        "/api/wallpapers/immich/" + a.ID,
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "dark",
			ThemeColor:   "#141a24",
		})
	}

	m.mu.Lock()
	m.wallpapers = walls
	m.mu.Unlock()
	m.notify()
}

func (m *Manager) refreshFolderWallpapers(dir string) {
	if dir == "" {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		m.logger.Warn("folder wallpaper scan failed", "dir", dir, "error", err)
		return
	}

	walls := []model.Wallpaper{}
	fileMap := make(map[string]string)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		ext := strings.ToLower(filepath.Ext(entry.Name()))
		if ext != ".webp" && ext != ".jpg" && ext != ".jpeg" && ext != ".png" {
			continue
		}
		sum := sha256.Sum256([]byte(entry.Name()))
		id := hex.EncodeToString(sum[:8])
		full := filepath.Join(dir, entry.Name())
		fileMap[id] = full
		name := strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
		walls = append(walls, model.Wallpaper{
			ID:           "folder:" + id,
			Name:         name,
			Source:       "folder",
			BgURL:        "/api/wallpapers/folder/" + id,
			FocalDesktop: "50% 50%",
			FocalMobile:  "50% 50%",
			Tone:         "dark",
			ThemeColor:   "#141a24",
		})
	}
	sort.Slice(walls, func(i, j int) bool { return walls[i].Name < walls[j].Name })
	if len(walls) > 32 {
		walls = walls[:32]
	}

	m.mu.Lock()
	m.wallpapers = walls
	m.folderFiles = fileMap
	m.mu.Unlock()
	m.notify()
}

func (m *Manager) HandleServeWallpaper(w http.ResponseWriter, r *http.Request) {
	provider := r.PathValue("provider")
	id := r.PathValue("id")
	if id == "" || strings.ContainsAny(id, "/\\.") {
		http.NotFound(w, r)
		return
	}

	switch provider {
	case "folder":
		m.mu.RLock()
		path := m.folderFiles[id]
		m.mu.RUnlock()
		if path == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
		http.ServeFile(w, r, path)
		return

	case "immich":
		cfg := m.cfg.Plugins.Wallpapers
		if cfg == nil || strings.ToLower(cfg.Provider) != "immich" || cfg.URL == "" || cfg.APIKey == "" {
			http.NotFound(w, r)
			return
		}
		cachePath := filepath.Join(m.wallDir, "immich-"+id+".jpg")
		if data, err := os.ReadFile(cachePath); err == nil && len(data) > 0 {
			w.Header().Set("Content-Type", "image/jpeg")
			w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
			_, _ = w.Write(data)
			return
		}
		endpoint := fmt.Sprintf("%s/api/assets/%s/thumbnail?size=preview", strings.TrimRight(cfg.URL, "/"), url.PathEscape(id))
		req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, endpoint, nil)
		if err != nil {
			http.Error(w, "invalid request", http.StatusBadRequest)
			return
		}
		req.Header.Set("x-api-key", cfg.APIKey)
		resp, err := m.client.Do(req)
		if err != nil || resp.StatusCode != http.StatusOK {
			if resp != nil {
				_ = resp.Body.Close()
			}
			http.Error(w, "wallpaper unavailable", http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()

		data, err := io.ReadAll(io.LimitReader(resp.Body, 8*1024*1024))
		if err != nil || len(data) == 0 {
			http.Error(w, "failed reading wallpaper", http.StatusBadGateway)
			return
		}
		_ = os.WriteFile(cachePath, data, 0o644)

		ct := resp.Header.Get("Content-Type")
		if ct == "" {
			ct = "image/jpeg"
		}
		w.Header().Set("Content-Type", ct)
		w.Header().Set("Cache-Control", "public, max-age=604800, immutable")
		_, _ = w.Write(data)
		return

	default:
		http.NotFound(w, r)
	}
}
