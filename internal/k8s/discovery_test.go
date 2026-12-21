package k8s

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestParseHTTPRouteAndAnnotations(t *testing.T) {
	route := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "gateway.networking.k8s.io/v1",
			"kind":       "HTTPRoute",
			"metadata": map[string]any{
				"name":      "karakeep-route",
				"namespace": "reading-list",
				"annotations": map[string]any{
					AnnotationPrefix + "dock":        "true",
					AnnotationPrefix + "order":       "15",
					AnnotationPrefix + "modes":       "chill,work",
					AnnotationPrefix + "description": "Saved links",
				},
			},
			"spec": map[string]any{
				"hostnames": []any{"keep.example.com"},
			},
		},
	}

	app, ok := ParseHTTPRoute(route, true)
	if !ok {
		t.Fatalf("expected HTTPRoute to be included")
	}
	if app.Name != "Karakeep" || app.Group != "Reading List" {
		t.Fatalf("unexpected title casing: name=%q group=%q", app.Name, app.Group)
	}
	if app.URL != "https://keep.example.com" || !app.Dock || app.Order != 15 {
		t.Fatalf("unexpected fields: %+v", app)
	}

	// Hidden annotation suppresses discovery
	route.SetAnnotations(map[string]string{AnnotationPrefix + "hidden": "true"})
	if _, ok := ParseHTTPRoute(route, true); ok {
		t.Fatalf("expected hidden HTTPRoute to be excluded")
	}
}

func TestParseIngressAndService(t *testing.T) {
	ing := &networkingv1.Ingress{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "grafana",
			Namespace: "monitoring",
			Annotations: map[string]string{
				AnnotationPrefix + "bang": "gr",
			},
		},
		Spec: networkingv1.IngressSpec{
			Rules: []networkingv1.IngressRule{{Host: "grafana.example.com"}},
		},
	}
	app, ok := ParseIngress(ing, true)
	if !ok || app.URL != "https://grafana.example.com" || app.Bang != "gr" {
		t.Fatalf("unexpected ingress parse: ok=%v app=%+v", ok, app)
	}

	// Service requires explicit enabled=true and url
	svc := &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "router",
			Namespace: "network",
		},
	}
	if _, ok := ParseService(svc, false); ok {
		t.Fatalf("expected unannotated service to be skipped")
	}
	svc.Annotations = map[string]string{
		AnnotationPrefix + "enabled": "true",
		AnnotationPrefix + "url":     "https://router.local",
	}
	svcApp, ok := ParseService(svc, false)
	if !ok || svcApp.URL != "https://router.local" {
		t.Fatalf("expected annotated service to be included: %+v", svcApp)
	}
}

func TestAutoBangAvoidsReservedAndCollisions(t *testing.T) {
	apps := []App{
		{ID: "1", Name: "Grafana"},
		{ID: "2", Name: "Gatus"},
		{ID: "3", Name: "Home Assistant"},
	}
	assignAutoBangs(apps)
	if apps[0].Bang == "g" {
		t.Fatalf("auto bang must not collide with reserved !g, got %q", apps[0].Bang)
	}
	if apps[0].Bang == apps[1].Bang {
		t.Fatalf("auto bangs must not collide: %q vs %q", apps[0].Bang, apps[1].Bang)
	}
	if apps[2].Bang != "ha" {
		t.Fatalf("expected initials bang ha for Home Assistant, got %q", apps[2].Bang)
	}
}
