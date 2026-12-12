// Package store holds the database pool, transaction helper and the row types shared by every feature.
package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// DB is satisfied by *pgxpool.Pool and pgx.Tx, so helpers work inside or outside a transaction.
type DB interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func Open(ctx context.Context, dsn string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 10
	return pgxpool.NewWithConfig(ctx, cfg)
}

// Tx runs fn in one transaction; any error rolls back.
func Tx(ctx context.Context, pool *pgxpool.Pool, fn func(tx pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, pool, fn)
}

// One returns the first row as T (struct fields tagged `db:"col"`), or nil when there is no row.
func One[T any](ctx context.Context, db DB, sql string, args ...any) (*T, error) {
	rows, err := db.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	v, err := pgx.CollectOneRow(rows, pgx.RowToAddrOfStructByNameLax[T])
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return v, err
}

// All returns every row as T.
func All[T any](ctx context.Context, db DB, sql string, args ...any) ([]T, error) {
	rows, err := db.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByNameLax[T])
	if out == nil {
		out = []T{}
	}
	return out, err
}

// IsUniqueViolation reports a Postgres unique_violation (23505), optionally on a named constraint.
func IsUniqueViolation(err error, constraint ...string) bool {
	var pg *pgconn.PgError
	if !errors.As(err, &pg) || pg.Code != "23505" {
		return false
	}
	return len(constraint) == 0 || pg.ConstraintName == constraint[0]
}

type User struct {
	ID                 string     `db:"id" json:"id"`
	SentraID           string     `db:"sentra_id" json:"sentraId"`
	Email              string     `db:"email" json:"email"`
	EmailVerified      bool       `db:"email_verified" json:"emailVerified"`
	Name               string     `db:"name" json:"name"`
	Username           *string    `db:"username" json:"username"`
	AvatarURL          *string    `db:"avatar_url" json:"avatarUrl"`
	IsPlatformAdmin    bool       `db:"is_platform_admin" json:"isPlatformAdmin"`
	CanCreateWorkspace bool       `db:"can_create_workspace" json:"canCreateWorkspace"`
	SentraRoles        []string   `db:"sentra_roles" json:"sentraRoles"`
	LastLoginAt        *time.Time `db:"last_login_at" json:"lastLoginAt"`
	CreatedAt          time.Time  `db:"created_at" json:"createdAt"`
}

type Workspace struct {
	ID                string     `db:"id" json:"id"`
	Name              string     `db:"name" json:"name"`
	Slug              string     `db:"slug" json:"slug"`
	Description       string     `db:"description" json:"description"`
	Visibility        string     `db:"visibility" json:"visibility"`
	RequireReview     bool       `db:"require_review" json:"requireReview"`
	AllowSelfApproval bool       `db:"allow_self_approval" json:"allowSelfApproval"`
	Noindex           bool       `db:"noindex" json:"noindex"`
	CreatedBy         *string    `db:"created_by" json:"createdBy"`
	DeletedAt         *time.Time `db:"deleted_at" json:"deletedAt"`
	CreatedAt         time.Time  `db:"created_at" json:"createdAt"`
}

type APIToken struct {
	ID              string     `db:"id" json:"id"`
	WorkspaceID     *string    `db:"workspace_id" json:"workspaceId"`
	UserID          *string    `db:"user_id" json:"userId"`
	ReviewProjectID *string    `db:"review_project_id" json:"reviewProjectId"`
	Name            string     `db:"name" json:"name"`
	TokenHash       string     `db:"token_hash" json:"-"`
	Prefix          string     `db:"prefix" json:"prefix"`
	Scopes          []string   `db:"scopes" json:"scopes"`
	GroupScope      []string   `db:"group_scope" json:"groupScope"` // nil = all groups; "" = root
	CreatedBy       string     `db:"created_by" json:"createdBy"`
	LastUsedAt      *time.Time `db:"last_used_at" json:"lastUsedAt"`
	RevokedAt       *time.Time `db:"revoked_at" json:"revokedAt"`
	CreatedAt       time.Time  `db:"created_at" json:"createdAt"`
}

func (t *APIToken) HasScope(s string) bool {
	for _, x := range t.Scopes {
		if x == s {
			return true
		}
	}
	return false
}

type ReviewProject struct {
	ID                string    `db:"id" json:"id"`
	Slug              string    `db:"slug" json:"slug"`
	Name              string    `db:"name" json:"name"`
	RfcSeq            int       `db:"rfc_seq" json:"rfcSeq"`
	AllowSelfApproval bool      `db:"allow_self_approval" json:"allowSelfApproval"`
	CreatedBy         *string   `db:"created_by" json:"createdBy"`
	CreatedAt         time.Time `db:"created_at" json:"createdAt"`
	WorkspaceID       *string   `db:"workspace_id" json:"workspaceId"` // nil = standalone project
}
