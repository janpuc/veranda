package discovery

import (
	"io"
	"log/slog"
	"testing"

	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/janpuc/veranda/internal/config"
)

func TestGetVerandaAnnotationsAndDockerLabels(t *testing.T) {
	prefix := "getveranda.dev"

	route := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "gateway.networking.k8s.io/v1",
			"kind":       "HTTPRoute",
			"metadata": map[string]any{
				"name":      "karakeep-route",
				"namespace": "reading",
				"annotations": map[string]any{
					prefix + "/dock":   "include",
					prefix + "/search": "include",
					prefix + "/weight": "15",
				},
			},
			"spec": map[string]any{
				"hostnames": []any{"keep.example.com"},
			},
		},
	}

	app, ok := ParseHTTPRoute(prefix, route, true)
	if !ok {
		t.Fatalf("expected HTTPRoute included")
	}
	if app.Dock != "include" || app.Search != "include" || app.Weight != 15 || app.Name != "Karakeep" {
		t.Fatalf("unexpected route app: %+v", app)
	}

	// Exclude from dock and search
	ing := &networkingv1.Ingress{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "webhooks",
			Namespace: "internal",
			Annotations: map[string]string{
				prefix + "/dock":   "exclude",
				prefix + "/search": "exclude",
			},
		},
		Spec: networkingv1.IngressSpec{
			Rules: []networkingv1.IngressRule{{Host: "hooks.example.com"}},
		},
	}
	ingApp, ok := ParseIngress(prefix, ing, true)
	if !ok || ingApp.Dock != "exclude" || ingApp.Search != "exclude" {
		t.Fatalf("unexpected ingress exclude parse: ok=%v app=%+v", ok, ingApp)
	}

	// Docker container labels
	containers := []dockerContainer{
		{
			ID:    "abc123456789",
			Names: []string{"/proxmox-helper"},
			Labels: map[string]string{
				"com.docker.compose.project": "infra",
				prefix + ".enable":           "true",
				prefix + ".url":              "https://pve.local:8006",
				prefix + ".name":             "Proxmox",
				prefix + ".dock":             "include",
				prefix + ".weight":           "5",
			},
		},
		{
			ID:     "def987654321",
			Names:  []string{"/redis"},
			Labels: map[string]string{},
		},
	}
	dockerApps := ParseDockerContainers(prefix, containers)
	if len(dockerApps) != 1 || dockerApps[0].Name != "Proxmox" || dockerApps[0].Weight != 5 || dockerApps[0].Group != "Infra" {
		t.Fatalf("unexpected docker apps: %+v", dockerApps)
	}

	// Static precedence & weight sorting
	w1 := 50
	w2 := 10
	cfg := config.Default()
	cfg.Discovery.Static = []config.StaticAppConfig{
		{ID: "s1", Name: "Second", URL: "https://two.local", Weight: &w1},
		{ID: "s2", Name: "First", URL: "https://one.local", Weight: &w2, Dock: "include"},
	}
	reg := NewRegistry(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
	apps := reg.Apps()
	if len(apps) != 2 || apps[0].Name != "First" || apps[1].Name != "Second" {
		t.Fatalf("expected weight-sorted static apps, got %+v", apps)
	}
}
