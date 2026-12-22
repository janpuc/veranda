package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/janpuc/veranda/internal/config"
	"github.com/janpuc/veranda/internal/store"
)

const (
	sessionCookieName = "veranda_session"
	oauthCookieName   = "veranda_oauth"
	sessionTTL        = 30 * 24 * time.Hour
)

type ctxKey string

const userCtxKey ctxKey = "veranda_user"

type Manager struct {
	cfg      *config.Config
	store    *store.Store
	secret   []byte
	secure   bool
	provider *oidc.Provider
	verifier *oidc.IDTokenVerifier
	oauthCfg *oauth2.Config
}

type oauthStateCookie struct {
	State        string `json:"s"`
	Nonce        string `json:"n"`
	CodeVerifier string `json:"v"`
	ReturnTo     string `json:"r"`
	Exp          int64  `json:"e"`
}

func New(ctx context.Context, cfg *config.Config, st *store.Store) (*Manager, error) {
	m := &Manager{
		cfg:    cfg,
		store:  st,
		secret: []byte(cfg.Auth.SessionSecret),
		secure: strings.HasPrefix(cfg.Server.PublicURL, "https://"),
	}

	switch cfg.Auth.Mode {
	case "none":
		_ = st.UpsertUser(ctx, store.User{ID: "default", Name: "Local"})
		return m, nil
	case "forward_auth":
		return m, nil
	case "oidc":
		provider, err := oidc.NewProvider(ctx, cfg.Auth.OIDC.Issuer)
		if err != nil {
			return nil, fmt.Errorf("oidc discovery (%s): %w", cfg.Auth.OIDC.Issuer, err)
		}
		m.provider = provider
		m.verifier = provider.Verifier(&oidc.Config{ClientID: cfg.Auth.OIDC.ClientID})
		m.oauthCfg = &oauth2.Config{
			ClientID:     cfg.Auth.OIDC.ClientID,
			ClientSecret: cfg.Auth.OIDC.ClientSecret,
			RedirectURL:  cfg.Server.PublicURL + "/auth/callback",
			Endpoint:     provider.Endpoint(),
			Scopes:       []string{oidc.ScopeOpenID, "profile", "email", "groups"},
		}
		return m, nil
	default:
		return nil, fmt.Errorf("unknown auth mode: %s", cfg.Auth.Mode)
	}
}

func UserFromContext(ctx context.Context) *store.User {
	if u, ok := ctx.Value(userCtxKey).(*store.User); ok {
		return u
	}
	return nil
}

func (m *Manager) ResolveUser(r *http.Request) *store.User {
	if m.cfg.Auth.Mode == "none" {
		return &store.User{ID: "default", Name: "Local"}
	}

	// Bearer personal API token works in both forward_auth and oidc modes (for extension sync)
	if authz := r.Header.Get("Authorization"); strings.HasPrefix(authz, "Bearer ") {
		raw := strings.TrimSpace(strings.TrimPrefix(authz, "Bearer "))
		if raw != "" {
			if u, err := m.store.LookupAPITokenUser(r.Context(), raw); err == nil && u != nil {
				return u
			}
		}
	}

	if m.cfg.Auth.Mode == "forward_auth" {
		return m.resolveForwardAuth(r)
	}

	cookie, err := r.Cookie(sessionCookieName)
	if err == nil && cookie.Value != "" {
		if sid, ok := m.verifySignedValue(cookie.Value); ok {
			if u, err := m.store.GetSessionUser(r.Context(), sid); err == nil && u != nil {
				return u
			}
		}
	}
	return nil
}

func (m *Manager) resolveForwardAuth(r *http.Request) *store.User {
	fa := m.cfg.Auth.ForwardAuth
	uid := strings.TrimSpace(r.Header.Get(fa.UserHeader))
	if uid == "" {
		return nil
	}
	email := strings.TrimSpace(r.Header.Get(fa.EmailHeader))
	name := strings.TrimSpace(r.Header.Get(fa.NameHeader))
	if name == "" {
		name = uid
	}
	var groups []string
	if rawGroups := strings.TrimSpace(r.Header.Get(fa.GroupsHeader)); rawGroups != "" {
		for _, g := range strings.Split(rawGroups, ",") {
			if g = strings.TrimSpace(g); g != "" {
				groups = append(groups, g)
			}
		}
	}
	if !groupAllowed(groups, fa.AllowedGroups) {
		return nil
	}
	u := store.User{ID: uid, Email: email, Name: name, Groups: groups}
	_ = m.store.UpsertUser(r.Context(), u)
	return &u
}

func (m *Manager) ResolveUserWithQueryToken(r *http.Request) *store.User {
	if u := m.ResolveUser(r); u != nil {
		return u
	}
	if tok := strings.TrimSpace(r.URL.Query().Get("token")); tok != "" {
		if u, err := m.store.LookupAPITokenUser(r.Context(), tok); err == nil && u != nil {
			return u
		}
	}
	return nil
}

func (m *Manager) RequireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := m.ResolveUser(r)
		if u == nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			if m.cfg.Auth.Mode == "oidc" {
				_, _ = w.Write([]byte(`{"error":"unauthorized","loginUrl":"/auth/login"}`))
			} else {
				_, _ = w.Write([]byte(`{"error":"unauthorized"}`))
			}
			return
		}
		ctx := context.WithValue(r.Context(), userCtxKey, u)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (m *Manager) HandleLogin(w http.ResponseWriter, r *http.Request) {
	if m.cfg.Auth.Mode != "oidc" {
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}
	state, err := randomURLToken(24)
	if err != nil {
		http.Error(w, "failed to generate state", http.StatusInternalServerError)
		return
	}
	nonce, err := randomURLToken(24)
	if err != nil {
		http.Error(w, "failed to generate nonce", http.StatusInternalServerError)
		return
	}
	verifier := oauth2.GenerateVerifier()

	returnTo := r.URL.Query().Get("next")
	if returnTo == "" || !strings.HasPrefix(returnTo, "/") || strings.HasPrefix(returnTo, "//") {
		returnTo = "/"
	}

	payload, _ := json.Marshal(oauthStateCookie{
		State:        state,
		Nonce:        nonce,
		CodeVerifier: verifier,
		ReturnTo:     returnTo,
		Exp:          time.Now().Add(10 * time.Minute).Unix(),
	})
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	http.SetCookie(w, &http.Cookie{
		Name:     oauthCookieName,
		Value:    m.signValue(encoded),
		Path:     "/auth",
		HttpOnly: true,
		Secure:   m.secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   600,
	})

	authURL := m.oauthCfg.AuthCodeURL(
		state,
		oauth2.S256ChallengeOption(verifier),
		oidc.Nonce(nonce),
	)
	http.Redirect(w, r, authURL, http.StatusFound)
}

func (m *Manager) HandleCallback(w http.ResponseWriter, r *http.Request) {
	if m.cfg.Auth.Mode != "oidc" {
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}
	c, err := r.Cookie(oauthCookieName)
	if err != nil {
		http.Error(w, "missing oauth state cookie", http.StatusBadRequest)
		return
	}
	rawEncoded, ok := m.verifySignedValue(c.Value)
	if !ok {
		http.Error(w, "invalid oauth state signature", http.StatusBadRequest)
		return
	}
	rawJSON, err := base64.RawURLEncoding.DecodeString(rawEncoded)
	if err != nil {
		http.Error(w, "malformed oauth state", http.StatusBadRequest)
		return
	}
	var st oauthStateCookie
	if err := json.Unmarshal(rawJSON, &st); err != nil || time.Now().Unix() > st.Exp {
		http.Error(w, "expired oauth state", http.StatusBadRequest)
		return
	}
	if r.URL.Query().Get("state") != st.State {
		http.Error(w, "state mismatch", http.StatusBadRequest)
		return
	}
	code := r.URL.Query().Get("code")
	if code == "" {
		http.Error(w, "missing authorization code", http.StatusBadRequest)
		return
	}

	token, err := m.oauthCfg.Exchange(r.Context(), code, oauth2.VerifierOption(st.CodeVerifier))
	if err != nil {
		http.Error(w, "token exchange failed", http.StatusUnauthorized)
		return
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok || rawIDToken == "" {
		http.Error(w, "missing id_token", http.StatusUnauthorized)
		return
	}
	idToken, err := m.verifier.Verify(r.Context(), rawIDToken)
	if err != nil {
		http.Error(w, "id_token verification failed", http.StatusUnauthorized)
		return
	}
	if idToken.Nonce != st.Nonce {
		http.Error(w, "nonce mismatch", http.StatusUnauthorized)
		return
	}

	var claims struct {
		Subject           string   `json:"sub"`
		Email             string   `json:"email"`
		Name              string   `json:"name"`
		PreferredUsername string   `json:"preferred_username"`
		Groups            []string `json:"groups"`
	}
	if err := idToken.Claims(&claims); err != nil {
		http.Error(w, "failed reading claims", http.StatusUnauthorized)
		return
	}

	if len(claims.Groups) == 0 && len(m.cfg.Auth.OIDC.AllowedGroups) > 0 {
		if ui, err := m.provider.UserInfo(r.Context(), oauth2.StaticTokenSource(token)); err == nil {
			var uiClaims struct {
				Groups []string `json:"groups"`
			}
			_ = ui.Claims(&uiClaims)
			claims.Groups = uiClaims.Groups
		}
	}

	if !groupAllowed(claims.Groups, m.cfg.Auth.OIDC.AllowedGroups) {
		http.Error(w, "forbidden: group not allowed", http.StatusForbidden)
		return
	}

	displayName := claims.Name
	if displayName == "" {
		displayName = claims.PreferredUsername
	}
	if displayName == "" {
		displayName = claims.Email
	}
	user := store.User{
		ID:     claims.Subject,
		Email:  claims.Email,
		Name:   displayName,
		Groups: claims.Groups,
	}
	if err := m.store.UpsertUser(r.Context(), user); err != nil {
		http.Error(w, "failed storing user", http.StatusInternalServerError)
		return
	}
	sid, err := m.store.CreateSession(r.Context(), user.ID, sessionTTL)
	if err != nil {
		http.Error(w, "failed creating session", http.StatusInternalServerError)
		return
	}

	http.SetCookie(w, &http.Cookie{
		Name:     oauthCookieName,
		Value:    "",
		Path:     "/auth",
		HttpOnly: true,
		Secure:   m.secure,
		MaxAge:   -1,
	})
	http.SetCookie(w, m.SessionCookie(sid))
	http.Redirect(w, r, st.ReturnTo, http.StatusFound)
}

func (m *Manager) SessionCookie(sessionID string) *http.Cookie {
	return &http.Cookie{
		Name:     sessionCookieName,
		Value:    m.signValue(sessionID),
		Path:     "/",
		HttpOnly: true,
		Secure:   m.secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(sessionTTL.Seconds()),
	}
}

func (m *Manager) HandleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookieName); err == nil {
		if sid, ok := m.verifySignedValue(c.Value); ok {
			_ = m.store.DeleteSession(r.Context(), sid)
		}
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		Secure:   m.secure,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	w.WriteHeader(http.StatusNoContent)
}

func groupAllowed(userGroups, allowedGroups []string) bool {
	if len(allowedGroups) == 0 {
		return true
	}
	allowed := make(map[string]struct{}, len(allowedGroups))
	for _, g := range allowedGroups {
		allowed[strings.ToLower(g)] = struct{}{}
	}
	for _, g := range userGroups {
		if _, ok := allowed[strings.ToLower(g)]; ok {
			return true
		}
	}
	return false
}

func (m *Manager) signValue(val string) string {
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(val))
	sig := hex.EncodeToString(mac.Sum(nil))
	return val + "." + sig
}

func (m *Manager) verifySignedValue(signed string) (string, bool) {
	idx := strings.LastIndexByte(signed, '.')
	if idx <= 0 || idx == len(signed)-1 {
		return "", false
	}
	val := signed[:idx]
	sigHex := signed[idx+1:]
	sig, err := hex.DecodeString(sigHex)
	if err != nil {
		return "", false
	}
	mac := hmac.New(sha256.New, m.secret)
	mac.Write([]byte(val))
	expected := mac.Sum(nil)
	if !hmac.Equal(sig, expected) {
		return "", false
	}
	return val, true
}

func randomURLToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", errors.New("rand failure")
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
