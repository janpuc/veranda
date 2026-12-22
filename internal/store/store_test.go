package store

import (
	"context"
	"testing"
	"time"
)

func TestStoreLifecycle(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer s.Close()

	ctx := context.Background()
	u := User{ID: "u1", Email: "test@example.com", Name: "Tester", Groups: []string{"homelab"}}
	if err := s.UpsertUser(ctx, u); err != nil {
		t.Fatalf("upsert user: %v", err)
	}

	gotUser, err := s.GetUser(ctx, "u1")
	if err != nil || gotUser == nil || gotUser.Name != "Tester" {
		t.Fatalf("unexpected user: %+v, err=%v", gotUser, err)
	}

	t1 := time.Now().UTC()
	t2 := t1.Add(10 * time.Second)

	p2 := DefaultPrefs()
	p2.Profile = "work"
	p2.WallpaperID = "misty-pines"
	p2.UpdatedAt = t2.Format(time.RFC3339Nano)
	saved, err := s.SavePrefs(ctx, "u1", p2)
	if err != nil || saved.Profile != "work" {
		t.Fatalf("save newer prefs failed: %+v, err=%v", saved, err)
	}

	p1 := DefaultPrefs()
	p1.Profile = "chill"
	p1.WallpaperID = "alpine-dusk"
	p1.UpdatedAt = t1.Format(time.RFC3339Nano)
	merged, err := s.SavePrefs(ctx, "u1", p1)
	if err != nil {
		t.Fatalf("save stale prefs err: %v", err)
	}
	if merged.Profile != "work" || merged.WallpaperID != "misty-pines" {
		t.Fatalf("expected newer prefs to win, got %+v", merged)
	}

	tok, plain, err := s.CreateAPIToken(ctx, "u1", "Chrome Extension")
	if err != nil || tok.ID == "" || plain == "" {
		t.Fatalf("create token failed: %v", err)
	}
	tokUser, err := s.LookupAPITokenUser(ctx, plain)
	if err != nil || tokUser == nil || tokUser.ID != "u1" {
		t.Fatalf("lookup token failed: %+v, err=%v", tokUser, err)
	}
	if err := s.DeleteAPIToken(ctx, "u1", tok.ID); err != nil {
		t.Fatalf("delete token: %v", err)
	}
	tokUser, _ = s.LookupAPITokenUser(ctx, plain)
	if tokUser != nil {
		t.Fatalf("deleted token still resolved")
	}

	sid, err := s.CreateSession(ctx, "u1", time.Hour)
	if err != nil {
		t.Fatalf("create session: %v", err)
	}
	sessUser, err := s.GetSessionUser(ctx, sid)
	if err != nil || sessUser == nil || sessUser.ID != "u1" {
		t.Fatalf("get session user failed: %+v, err=%v", sessUser, err)
	}
}
