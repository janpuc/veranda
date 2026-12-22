package discovery

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"time"

	"github.com/janpuc/veranda/internal/model"
)

type dockerContainer struct {
	ID     string            `json:"Id"`
	Names  []string          `json:"Names"`
	Labels map[string]string `json:"Labels"`
}

func (r *Registry) startDocker(ctx context.Context) {
	cfg := r.cfg.Discovery.Docker
	if cfg == nil {
		return
	}
	client, baseURL := dockerHTTPClient(cfg.Host)

	poll := func() {
		apps, err := fetchDockerApps(ctx, client, baseURL, r.cfg.Server.AnnotationPrefix)
		if err != nil {
			r.logger.Warn("docker discovery poll failed", "error", err)
			return
		}
		r.setSource("docker", apps)
	}

	go func() {
		poll()
		ticker := time.NewTicker(20 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				poll()
			}
		}
	}()
}

func dockerHTTPClient(host string) (*http.Client, string) {
	if strings.HasPrefix(host, "unix://") {
		sockPath := strings.TrimPrefix(host, "unix://")
		return &http.Client{
			Timeout: 5 * time.Second,
			Transport: &http.Transport{
				DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
					return (&net.Dialer{Timeout: 3 * time.Second}).DialContext(ctx, "unix", sockPath)
				},
			},
		}, "http://docker"
	}
	return &http.Client{Timeout: 5 * time.Second}, strings.TrimRight(host, "/")
}

func fetchDockerApps(ctx context.Context, client *http.Client, baseURL, prefix string) ([]model.App, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/containers/json", nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var containers []dockerContainer
	if err := json.NewDecoder(resp.Body).Decode(&containers); err != nil {
		return nil, err
	}
	return ParseDockerContainers(prefix, containers), nil
}

func ParseDockerContainers(prefix string, containers []dockerContainer) []model.App {
	out := make([]model.App, 0)
	for _, c := range containers {
		cname := ""
		if len(c.Names) > 0 {
			cname = strings.TrimPrefix(c.Names[0], "/")
		}
		if cname == "" {
			cname = c.ID[:min(12, len(c.ID))]
		}
		group := c.Labels["com.docker.compose.project"]
		if group == "" {
			group = "Docker"
		}
		app, ok := parseMetadataApp(
			prefix,
			"docker/"+cname,
			group,
			cname,
			"",
			"docker",
			c.Labels,
			false, // containers require getveranda.dev.enable=true (or enabled=true)
		)
		if ok {
			out = append(out, app)
		}
	}
	return out
}
