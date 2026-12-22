package discovery

import (
	"context"
	"io"
	"log/slog"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/janpuc/veranda/internal/config"
)

func TestVerandaEntrySecretsDedupAndProfileRules(t *testing.T) {
	prefix := "getveranda.dev"

	// 1. VerandaEntry with secretRef and per-profile rules
	entry := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "getveranda.dev/v1alpha1",
			"kind":       "VerandaEntry",
			"metadata": map[string]any{
				"name":      "private-bank",
				"namespace": "finance",
			},
			"spec": map[string]any{
				"category": "Personal",
				"dock":     "include",
				"weight":   int64(15),
				"secretRef": map[string]any{
					"name": "private-bank-secret",
				},
				"profileRules": map[string]any{
					"work": map[string]any{
						"hidden": true,
					},
					"chill": map[string]any{
						"dock":   "include",
						"weight": int64(5),
					},
				},
			},
		},
	}

	fakeSecret := func(_ context.Context, ns, name, key string) string {
		if ns == "finance" && name == "private-bank-secret" {
			switch key {
			case "name":
				return "My Bank"
			case "url":
				return "https://bank.private.example"
			}
		}
		return ""
	}

	app, ok := ParseVerandaEntry(context.Background(), entry, fakeSecret)
	if !ok {
		t.Fatalf("expected VerandaEntry to parse")
	}
	if app.Name != "My Bank" || app.URL != "https://bank.private.example" || app.Category != "Personal" {
		t.Fatalf("unexpected VerandaEntry fields: %+v", app)
	}
	if app.ProfileRules["work"].Hidden == nil || !*app.ProfileRules["work"].Hidden {
		t.Fatalf("expected work hidden rule: %+v", app.ProfileRules)
	}

	// 2. Split-horizon duplicate HTTPRoutes collapse into one app
	cfg := config.Default()
	reg := NewRegistry(cfg, slog.New(slog.NewTextHandler(io.Discard, nil)), nil)

	extRoute := &unstructured.Unstructured{
		Object: map[string]any{
			"metadata": map[string]any{
				"name":      "immich-app",
				"namespace": "selfhosted",
				"annotations": map[string]any{
					prefix + "/category":          "Media",
					prefix + "/profile.work.dock": "exclude",
				},
			},
			"spec": map[string]any{"hostnames": []any{"photos.example.com"}},
		},
	}
	intRoute := &unstructured.Unstructured{
		Object: map[string]any{
			"metadata": map[string]any{
				"name":      "immich-internal",
				"namespace": "selfhosted",
			},
			"spec": map[string]any{"hostnames": []any{"photos.example.com"}},
		},
	}

	a1, ok1 := ParseHTTPRoute(prefix, extRoute, true)
	a2, ok2 := ParseHTTPRoute(prefix, intRoute, true)
	if !ok1 || !ok2 {
		t.Fatalf("expected both routes parsed")
	}
	reg.upsert("kubernetes", a1.ID, a1, true)
	reg.upsert("kubernetes", a2.ID, a2, true)

	merged := reg.Apps()
	if len(merged) != 1 {
		t.Fatalf("expected split-horizon routes to dedupe to 1 app, got %d: %+v", len(merged), merged)
	}
	if merged[0].Name != "Immich" || merged[0].Category != "Media" || merged[0].ProfileRules["work"].Dock != "exclude" {
		t.Fatalf("unexpected merged app: %+v", merged[0])
	}
}
