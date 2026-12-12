// Package testdb gives DB-backed tests a migrated pool (DATABASE_URL, see app/backend/test.sh) and fixtures.
package testdb

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"sync"
	"testing"

	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/aetosky/atlas/be/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	once    sync.Once
	pool    *pgxpool.Pool
	openErr error
)

// Open returns a shared, migrated pool, or skips the test when DATABASE_URL is not set.
func Open(t testing.TB) *pgxpool.Pool {
	t.Helper()
	dsn := httpx.Env("DATABASE_URL")
	if dsn == "" {
		t.Skip("DATABASE_URL not set; run app/backend/test.sh")
	}
	once.Do(func() {
		ctx := context.Background()
		if pool, openErr = store.Open(ctx, dsn); openErr == nil {
			openErr = store.Migrate(ctx, pool, migrations.FS)
		}
	})
	if openErr != nil {
		t.Fatal(openErr)
	}
	return pool
}

// Uniq returns a short random suffix for slugs and emails, so tests never collide.
func Uniq() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// User inserts a user and returns its id.
func User(t testing.TB, p *pgxpool.Pool, email string) string {
	t.Helper()
	var id string
	err := p.QueryRow(context.Background(), `INSERT INTO users (sentra_id, email, email_verified, name, username)
		VALUES ($1, $2, true, $2, $3) RETURNING id`, "sentra-"+Uniq(), email, "u"+Uniq()).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// Workspace inserts a workspace (owner = ownerID, member role owner) and returns its id.
func Workspace(t testing.TB, p *pgxpool.Pool, slug, visibility string, requireReview bool, ownerID string) string {
	t.Helper()
	ctx := context.Background()
	var id string
	if err := p.QueryRow(ctx, `INSERT INTO workspaces (name, slug, visibility, require_review, created_by)
		VALUES ($1, $1, $2, $3, $4) RETURNING id`, slug, visibility, requireReview, ownerID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	Member(t, p, id, ownerID, "owner")
	return id
}

func Member(t testing.TB, p *pgxpool.Pool, workspaceID, userID, role string) {
	t.Helper()
	if _, err := p.Exec(context.Background(), `INSERT INTO members (workspace_id, user_id, role) VALUES ($1,$2,$3)
		ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role`, workspaceID, userID, role); err != nil {
		t.Fatal(err)
	}
}
