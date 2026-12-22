package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

type Store struct {
	db *sql.DB
}

type User struct {
	ID     string   `json:"id"`
	Email  string   `json:"email,omitempty"`
	Name   string   `json:"name"`
	Groups []string `json:"groups,omitempty"`
}

type CustomBang struct {
	Trigger     string `json:"trigger"`
	Name        string `json:"name"`
	URLTemplate string `json:"urlTemplate"`
}

type Prefs struct {
	Mode         string       `json:"mode"`
	WallpaperID  string       `json:"wallpaperId"`
	AutoNightDim bool         `json:"autoNightDim"`
	Clock24h     bool         `json:"clock24h"`
	ClockVisible bool         `json:"clockVisible"`
	ClockStyle   string       `json:"clockStyle"`
	PinnedIDs    []string     `json:"pinnedIds"`
	HiddenIDs    []string     `json:"hiddenIds"`
	CustomBangs  []CustomBang `json:"customBangs"`
	Scratchpad   string       `json:"scratchpad"`
	UpdatedAt    string       `json:"updatedAt"`
}

type APIToken struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Prefix     string `json:"prefix"`
	CreatedAt  string `json:"createdAt"`
	LastUsedAt string `json:"lastUsedAt,omitempty"`
}

func DefaultPrefs() Prefs {
	return Prefs{
		Mode:         "chill",
		WallpaperID:  "tatra-dusk",
		AutoNightDim: true,
		Clock24h:     true,
		ClockVisible: true,
		ClockStyle:   "oswald",
		PinnedIDs:    []string{},
		HiddenIDs:    []string{},
		CustomBangs:  []CustomBang{},
		Scratchpad:   "",
		UpdatedAt:    time.Unix(0, 0).UTC().Format(time.RFC3339),
	}
}

func Open(dataDir string) (*Store, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	dbPath := filepath.Join(dataDir, "veranda.db")
	dsn := fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(ON)", dbPath)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate sqlite: %w", err)
	}
	return s, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) migrate() error {
	const schema = `
CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	email TEXT NOT NULL DEFAULT '',
	name TEXT NOT NULL DEFAULT '',
	groups_json TEXT NOT NULL DEFAULT '[]',
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prefs (
	user_id TEXT PRIMARY KEY,
	data_json TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS api_tokens (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL,
	name TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	prefix TEXT NOT NULL,
	created_at TEXT NOT NULL,
	last_used_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_api_tokens_user ON api_tokens(user_id);
`
	_, err := s.db.Exec(schema)
	return err
}

func (s *Store) UpsertUser(ctx context.Context, u User) error {
	groupsJSON, err := json.Marshal(u.Groups)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO users (id, email, name, groups_json, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			email = excluded.email,
			name = excluded.name,
			groups_json = excluded.groups_json,
			updated_at = excluded.updated_at
	`, u.ID, u.Email, u.Name, string(groupsJSON), now)
	return err
}

func (s *Store) GetUser(ctx context.Context, id string) (*User, error) {
	var u User
	var groupsJSON string
	err := s.db.QueryRowContext(ctx, `SELECT id, email, name, groups_json FROM users WHERE id = ?`, id).
		Scan(&u.ID, &u.Email, &u.Name, &groupsJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	_ = json.Unmarshal([]byte(groupsJSON), &u.Groups)
	return &u, nil
}

func (s *Store) GetPrefs(ctx context.Context, userID string) (Prefs, error) {
	var dataJSON string
	err := s.db.QueryRowContext(ctx, `SELECT data_json FROM prefs WHERE user_id = ?`, userID).Scan(&dataJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return DefaultPrefs(), nil
	}
	if err != nil {
		return DefaultPrefs(), err
	}
	p := DefaultPrefs()
	if err := json.Unmarshal([]byte(dataJSON), &p); err != nil {
		return DefaultPrefs(), err
	}
	normalizePrefs(&p)
	return p, nil
}

func (s *Store) SavePrefs(ctx context.Context, userID string, incoming Prefs) (Prefs, error) {
	normalizePrefs(&incoming)
	now := time.Now().UTC()
	inTime, err := time.Parse(time.RFC3339Nano, incoming.UpdatedAt)
	if err != nil {
		inTime = now
		incoming.UpdatedAt = now.Format(time.RFC3339Nano)
	}

	existing, err := s.GetPrefs(ctx, userID)
	if err != nil {
		return Prefs{}, err
	}
	if exTime, err := time.Parse(time.RFC3339Nano, existing.UpdatedAt); err == nil {
		if inTime.Before(exTime) {
			return existing, nil
		}
	}

	raw, err := json.Marshal(incoming)
	if err != nil {
		return Prefs{}, err
	}
	_, err = s.db.ExecContext(ctx, `
		INSERT INTO prefs (user_id, data_json, updated_at)
		VALUES (?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET
			data_json = excluded.data_json,
			updated_at = excluded.updated_at
	`, userID, string(raw), incoming.UpdatedAt)
	if err != nil {
		return Prefs{}, err
	}
	return incoming, nil
}

func normalizePrefs(p *Prefs) {
	if p.Mode != "chill" && p.Mode != "work" {
		p.Mode = "chill"
	}
	if p.WallpaperID == "" {
		p.WallpaperID = "tatra-dusk"
	}
	if p.ClockStyle != "oswald" && p.ClockStyle != "editorial" && p.ClockStyle != "minimal" {
		p.ClockStyle = "oswald"
	}
	if p.PinnedIDs == nil {
		p.PinnedIDs = []string{}
	}
	if p.HiddenIDs == nil {
		p.HiddenIDs = []string{}
	}
	if p.CustomBangs == nil {
		p.CustomBangs = []CustomBang{}
	}
}

func (s *Store) CreateSession(ctx context.Context, userID string, ttl time.Duration) (string, error) {
	id, err := randomHex(32)
	if err != nil {
		return "", err
	}
	exp := time.Now().UTC().Add(ttl).Format(time.RFC3339)
	_, err = s.db.ExecContext(ctx, `INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`, id, userID, exp)
	if err != nil {
		return "", err
	}
	return id, nil
}

func (s *Store) GetSessionUser(ctx context.Context, sessionID string) (*User, error) {
	var userID, expStr string
	err := s.db.QueryRowContext(ctx, `SELECT user_id, expires_at FROM sessions WHERE id = ?`, sessionID).Scan(&userID, &expStr)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	exp, err := time.Parse(time.RFC3339, expStr)
	if err != nil || time.Now().UTC().After(exp) {
		_, _ = s.db.ExecContext(ctx, `DELETE FROM sessions WHERE id = ?`, sessionID)
		return nil, nil
	}
	return s.GetUser(ctx, userID)
}

func (s *Store) DeleteSession(ctx context.Context, sessionID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE id = ?`, sessionID)
	return err
}

func (s *Store) PruneExpiredSessions(ctx context.Context) error {
	now := time.Now().UTC().Format(time.RFC3339)
	_, err := s.db.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at < ?`, now)
	return err
}

func (s *Store) CreateAPIToken(ctx context.Context, userID, name string) (APIToken, string, error) {
	id, err := randomHex(12)
	if err != nil {
		return APIToken{}, "", err
	}
	secret, err := randomHex(24)
	if err != nil {
		return APIToken{}, "", err
	}
	plaintext := "vrd_" + secret
	hash := hashToken(plaintext)
	prefix := plaintext[:10]
	now := time.Now().UTC().Format(time.RFC3339)

	_, err = s.db.ExecContext(ctx, `
		INSERT INTO api_tokens (id, user_id, name, token_hash, prefix, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
	`, id, userID, name, hash, prefix, now)
	if err != nil {
		return APIToken{}, "", err
	}
	return APIToken{
		ID:        id,
		Name:      name,
		Prefix:    prefix,
		CreatedAt: now,
	}, plaintext, nil
}

func (s *Store) ListAPITokens(ctx context.Context, userID string) ([]APIToken, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, name, prefix, created_at, last_used_at
		FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []APIToken{}
	for rows.Next() {
		var t APIToken
		if err := rows.Scan(&t.ID, &t.Name, &t.Prefix, &t.CreatedAt, &t.LastUsedAt); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) DeleteAPIToken(ctx context.Context, userID, tokenID string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM api_tokens WHERE id = ? AND user_id = ?`, tokenID, userID)
	return err
}

func (s *Store) LookupAPITokenUser(ctx context.Context, plaintext string) (*User, error) {
	hash := hashToken(plaintext)
	var tokenID, userID string
	err := s.db.QueryRowContext(ctx, `SELECT id, user_id FROM api_tokens WHERE token_hash = ?`, hash).Scan(&tokenID, &userID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	_, _ = s.db.ExecContext(ctx, `UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, now, tokenID)
	return s.GetUser(ctx, userID)
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func randomHex(numBytes int) (string, error) {
	b := make([]byte, numBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
