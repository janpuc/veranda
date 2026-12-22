package icons

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestIconCacheWaitsForInFlightAndNeverCachesFallback(t *testing.T) {
	svgBody := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/slow.svg":
			time.Sleep(150 * time.Millisecond)
			w.Header().Set("Content-Type", "image/svg+xml")
			_, _ = w.Write([]byte(svgBody))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cache, err := NewCache(t.TempDir())
	if err != nil {
		t.Fatalf("new cache: %v", err)
	}

	// Trigger async fetch, then immediately request HandleServe: should wait and return real SVG
	u := cache.IconURL("TestApp", srv.URL+"/slow.svg", "")
	key := strings.TrimPrefix(strings.Split(u, "?")[0], "/api/icons/")

	req := httptest.NewRequest(http.MethodGet, "/api/icons/"+key, nil)
	req.SetPathValue("id", key)
	rec := httptest.NewRecorder()
	cache.HandleServe(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if rec.Header().Get("X-Veranda-Icon-Fallback") != "" {
		t.Fatalf("expected real icon, got fallback monogram")
	}
	if !strings.Contains(rec.Body.String(), "<circle") {
		t.Fatalf("expected fetched svg body, got %s", rec.Body.String())
	}

	// Subsequent IconURL should advertise s=1 ready version
	if ready := cache.IconURL("TestApp", srv.URL+"/slow.svg", ""); !strings.HasSuffix(ready, "?s=1") {
		t.Fatalf("expected ready suffix ?s=1, got %s", ready)
	}

	// Missing icon returns non-cacheable fallback monogram
	missingReq := httptest.NewRequest(http.MethodGet, "/api/icons/deadbeef00000000", nil)
	missingReq.SetPathValue("id", "deadbeef00000000")
	missingRec := httptest.NewRecorder()
	cache.HandleServe(missingRec, missingReq)
	if missingRec.Header().Get("Cache-Control") != "no-store" || missingRec.Header().Get("X-Veranda-Icon-Fallback") != "1" {
		t.Fatalf("fallback must be no-store with fallback header, got cc=%q hdr=%q", missingRec.Header().Get("Cache-Control"), missingRec.Header().Get("X-Veranda-Icon-Fallback"))
	}
}

func TestSlugAliasesAndTinting(t *testing.T) {
	urls := candidateURLs("Thelounge", "", "https://irc.example.com")
	joined := strings.Join(urls, "\n")
	if !strings.Contains(joined, "dashboard-icons/svg/thelounge.svg") {
		t.Fatalf("expected thelounge alias in candidates:\n%s", joined)
	}
	if !strings.Contains(joined, "dashboard-icons/png/thelounge.png") {
		t.Fatalf("expected png fallback in candidates:\n%s", joined)
	}

	tinted := string(tintMonochromeSVG([]byte(`<svg viewBox="0 0 24 24"><path d="M0 0"/></svg>`)))
	if !strings.Contains(tinted, `fill="#eef4fb"`) {
		t.Fatalf("expected monochrome svg to receive light fill, got %s", tinted)
	}
}
