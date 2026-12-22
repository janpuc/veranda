package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/store"
)

func TestSignedCookiesBearerAndForwardAuth(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg := config.Default()
	cfg.Server.PublicURL = "https://veranda.example.com"
	cfg.Auth.Mode = "oidc"
	cfg.Auth.OIDC.AllowedGroups = []string{"homelab"}
	cfg.Auth.SessionSecret = "0123456789abcdef0123456789abcdef"

	m := &Manager{
		cfg:    cfg,
		store:  st,
		secret: []byte(cfg.Auth.SessionSecret),
		secure: true,
	}

	ctx := context.Background()
	u := store.User{ID: "user-1", Name: "Alex", Groups: []string{"homelab"}}
	if err := st.UpsertUser(ctx, u); err != nil {
		t.Fatalf("upsert user: %v", err)
	}

	sid, err := st.CreateSession(ctx, u.ID, time.Hour)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	req.AddCookie(m.SessionCookie(sid))
	if got := m.ResolveUser(req); got == nil || got.ID != "user-1" {
		t.Fatalf("expected cookie user-1, got %+v", got)
	}

	badReq := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	badReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: m.signValue(sid) + "x"})
	if m.ResolveUser(badReq) != nil {
		t.Fatalf("expected tampered cookie to fail")
	}

	_, plain, err := st.CreateAPIToken(ctx, u.ID, "ext")
	if err != nil {
		t.Fatalf("create token: %v", err)
	}
	tokReq := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	tokReq.Header.Set("Authorization", "Bearer "+plain)
	if got := m.ResolveUser(tokReq); got == nil || got.ID != "user-1" {
		t.Fatalf("expected bearer user-1, got %+v", got)
	}

	// Forward-auth mode
	faCfg := config.Default()
	faCfg.Auth.Mode = "forward_auth"
	faCfg.Auth.ForwardAuth.AllowedGroups = []string{"admins"}
	faMgr, err := New(ctx, faCfg, st)
	if err != nil {
		t.Fatalf("new forward_auth manager: %v", err)
	}
	faReq := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	faReq.Header.Set("Remote-User", "jdoe")
	faReq.Header.Set("Remote-Email", "jdoe@example.com")
	faReq.Header.Set("Remote-Groups", "users, admins")
	if got := faMgr.ResolveUser(faReq); got == nil || got.ID != "jdoe" {
		t.Fatalf("expected forward_auth user jdoe, got %+v", got)
	}
	faDenied := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	faDenied.Header.Set("Remote-User", "guest")
	faDenied.Header.Set("Remote-Groups", "guests")
	if got := faMgr.ResolveUser(faDenied); got != nil {
		t.Fatalf("expected denied forward_auth group, got %+v", got)
	}
}
