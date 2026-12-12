package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Migrate applies SQL migrations from fsys (meta/_journal.json + NNNN_tag.sql), compatible with the
// Drizzle migrator: same drizzle.__drizzle_migrations table, same hash (sha256 of the file) and
// created_at (journal "when"), so databases migrated by the Node app continue where they stopped.
// New migration: add the .sql file (statements split by "--> statement-breakpoint") and a journal entry
// with a larger "when".
func Migrate(ctx context.Context, pool *pgxpool.Pool, fsys fs.FS) error {
	var journal struct {
		Entries []struct {
			When int64  `json:"when"`
			Tag  string `json:"tag"`
		} `json:"entries"`
	}
	raw, err := fs.ReadFile(fsys, "meta/_journal.json")
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, &journal); err != nil {
		return fmt.Errorf("journal: %w", err)
	}

	for i := 1; ; i++ {
		if err = pool.Ping(ctx); err == nil {
			break
		}
		if i == 10 {
			return err
		}
		log.Printf("[migrate] waiting for PostgreSQL [%d/10]: %v", i, err)
		time.Sleep(2 * time.Second)
	}

	return Tx(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `CREATE SCHEMA IF NOT EXISTS "drizzle"`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)`); err != nil {
			return err
		}
		var last int64
		if err := tx.QueryRow(ctx, `SELECT coalesce(max(created_at), 0) FROM "drizzle"."__drizzle_migrations"`).Scan(&last); err != nil {
			return err
		}
		applied := 0
		for _, e := range journal.Entries {
			if e.When <= last {
				continue
			}
			body, err := fs.ReadFile(fsys, e.Tag+".sql")
			if err != nil {
				return err
			}
			for _, stmt := range strings.Split(string(body), "--> statement-breakpoint") {
				if strings.TrimSpace(stmt) == "" {
					continue
				}
				if _, err := tx.Exec(ctx, stmt); err != nil {
					return fmt.Errorf("%s: %w", e.Tag, err)
				}
			}
			sum := sha256.Sum256(body)
			if _, err := tx.Exec(ctx, `INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)`, hex.EncodeToString(sum[:]), e.When); err != nil {
				return err
			}
			log.Printf("[migrate] applied %s", e.Tag)
			applied++
		}
		log.Printf("[migrate] done (%d applied)", applied)
		return nil
	})
}
