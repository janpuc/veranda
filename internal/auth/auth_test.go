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

func TestSignedCookiesAndBearerAuth(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer st.Close()

	cfg := &config.Config{
		PublicURL:         "https://veranda.example.com",
		AuthDisabled:      false,
		OIDCAllowedGroups: []string{"homelab"},
		SessionSecret:     "0123456789abcdef0123456789abcdef",
	}
	m := &Manager{
		cfg:    cfg,
		store:  st,
		secret: []byte(cfg.SessionSecret),
		secure: true,
	}

	ctx := context.Background()
	u := store.User{ID: "user-1", Name: "Alex", Groups: []string{"homelab"}}
	if err := st.UpsertUser(ctx, u); err != nil {
		t.Fatalf("upsert user: %v", err)
	}

	// Signed cookie roundtrip
	sid, err := st.CreateSession(ctx, u.ID, time.Hour)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: m.signValue(sid)})
	got := m.ResolveUser(req)
	if got == nil || got.ID != "user-1" {
		t.Fatalf("expected cookie user-1, got %+v", got)
	}

	// Tampered cookie rejected
	badReq := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	badReq.AddCookie(&http.Cookie{Name: sessionCookieName, Value: m.signValue(sid) + "x"})
	if m.ResolveUser(badReq) != nil {
		t.Fatalf("expected tampered cookie to fail")
	}

	// Bearer token auth
	_, plain, err := st.CreateAPIToken(ctx, u.ID, "ext")
	if err != nil {
		t.Fatalf("create token: %v", err)
	}
	tokReq := httptest.NewRequest(http.MethodGet, "/api/state.json", nil)
	tokReq.Header.Set("Authorization", "Bearer "+plain)
	gotTok := m.ResolveUser(tokReq)
	if gotTok == nil || gotTok.ID != "user-1" {
		t.Fatalf("expected bearer user-1, got %+v", gotTok)
	}

	// Group check
	if !m.isGroupAllowed([]string{"Homelab"}) {
		t.Fatalf("expected case-insensitive group match")
	}
	if m.isGroupAllowed([]string{"other"}) {
		t.Fatalf("expected non-matching group to be denied")
	}
}
