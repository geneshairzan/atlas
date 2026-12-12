// Package web serves the internal endpoints the Next.js frontend calls (/api/internal/...).
// nginx hides this prefix; only the frontend reaches it on 127.0.0.1. Responses use the row types'
// camelCase JSON (store.User etc.) and RFC 3339 times, which app/frontend/src/lib/be.ts revives to Date.
package web

import (
	"context"
	"net/http"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
)

// Access is what requireWorkspaceAccess returned to pages.
type Access struct {
	Workspace *store.Workspace `json:"workspace"`
	User      *store.User      `json:"user"`
	Role      *string          `json:"role"` // nil = not a member
	CanRead   bool             `json:"canRead"`
}

// Moved tells the frontend to redirect (old workspace slug).
func Moved(location string) error {
	return httpx.E(409, "moved", "Moved").With(map[string]string{"location": location})
}

// LoginRequired tells the frontend to redirect to /login?next=...
func LoginRequired(next string) error {
	return httpx.E(401, "unauthorized", "Authentication required").With(map[string]string{"next": next})
}

func NotFound() error { return httpx.E(404, "not_found", "Not found") }

// PageAccess mirrors requireWorkspaceAccess (app/frontend/src/lib/access.ts): unknown slug 404 (or "moved" for an
// old slug, restPath appended); private without access: login for anonymous, 404 for signed-in non-members;
// minRole ("" = none) requires membership of at least that role.
func PageAccess(ctx context.Context, db store.DB, r *http.Request, slug, minRole, restPath string) (*Access, error) {
	ws, movedTo, err := access.FindWorkspaceBySlug(ctx, db, slug)
	if err != nil {
		return nil, err
	}
	suffix := ""
	if restPath != "" {
		suffix = "/" + restPath
	}
	if ws == nil {
		if movedTo != "" {
			return nil, Moved("/w/" + movedTo + suffix)
		}
		return nil, NotFound()
	}
	user, err := access.SessionUser(ctx, db, r)
	if err != nil {
		return nil, err
	}
	var role string
	if user != nil {
		if role, err = access.GetRole(ctx, db, ws.ID, user.ID); err != nil {
			return nil, err
		}
	}
	canRead := ws.Visibility == "public" || role != ""

	// Canonical login target: /{owner}/{slug}/... (legacy /w/... when the owner is unknown).
	var owner string
	if ws.CreatedBy != nil {
		_ = db.QueryRow(ctx, `SELECT coalesce(username, '') FROM users WHERE id = $1`, *ws.CreatedBy).Scan(&owner)
	}
	if owner == "" {
		_ = db.QueryRow(ctx, `SELECT coalesce(u.username, '') FROM members m JOIN users u ON u.id = m.user_id
			WHERE m.workspace_id = $1 LIMIT 1`, ws.ID).Scan(&owner)
	}
	here := "/w/" + slug + suffix
	if owner != "" {
		here = "/" + owner + "/" + slug + suffix
	}
	if !canRead || (minRole != "" && !access.RoleAtLeast(role, minRole)) {
		if user == nil {
			return nil, LoginRequired(here)
		}
		return nil, NotFound()
	}
	a := &Access{Workspace: ws, User: user, CanRead: canRead}
	if role != "" {
		a.Role = &role
	}
	return a, nil
}

// RequireUser returns the signed-in user, or a login-required error with next.
func RequireUser(ctx context.Context, db store.DB, r *http.Request, next string) (*store.User, error) {
	u, err := access.SessionUser(ctx, db, r)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return nil, LoginRequired(next)
	}
	return u, nil
}

// Q reads a query parameter (unescaped).
func Q(r *http.Request, name string) string { return r.URL.Query().Get(name) }
