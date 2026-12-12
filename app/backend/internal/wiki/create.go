package wiki

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5"
)

// createWorkspace: POST /api/v1/workspaces {slug, name?, description?, visibility?}. User-level key with
// 'write' only (agents creating a missing workspace); the key's owner needs workspace:create and becomes owner.
// Port of app/frontend/src/app/new/actions.ts. Default visibility private.
func (a *api) createWorkspace(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return httpx.E(401, "unauthorized", "Authentication required")
	}
	t, err := access.TokenByHash(ctx, a.pool, strings.TrimSpace(raw))
	if err != nil {
		return err
	}
	if t == nil || t.RevokedAt != nil {
		return httpx.E(401, "unauthorized", "Invalid key")
	}
	if err := httpx.EnforceLimit("write", "token:"+t.ID); err != nil {
		return err
	}
	if t.UserID == nil {
		return httpx.E(403, "forbidden", "Only a user-level key can create a workspace")
	}
	if !t.HasScope("write") {
		return httpx.E(403, "forbidden", "Key lacks 'write' scope")
	}
	u, err := store.One[store.User](ctx, a.pool, `SELECT * FROM users WHERE id = $1`, *t.UserID)
	if err != nil {
		return err
	}
	if u == nil || !u.CanCreateWorkspace {
		return httpx.E(403, "forbidden", "Your account cannot create workspaces (missing workspace:create).")
	}
	if !strings.Contains(r.Header.Get("Content-Type"), "application/json") {
		return httpx.E(415, "unsupported_media_type", "Content-Type must be application/json")
	}
	var in struct {
		Slug        string `json:"slug"`
		Name        string `json:"name"`
		Description string `json:"description"`
		Visibility  string `json:"visibility"`
	}
	body, err := io.ReadAll(r.Body)
	if err != nil || json.Unmarshal(body, &in) != nil {
		return httpx.E(400, "invalid", "Body is not valid JSON")
	}
	slug := strings.ToLower(strings.TrimSpace(in.Slug))
	name, desc := strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if name == "" {
		name = slug
	}
	vis := "private"
	if in.Visibility == "public" {
		vis = "public"
	} else if in.Visibility != "" && in.Visibility != "private" {
		return httpx.E(400, "invalid", "visibility must be private or public")
	}
	if bad := ValidateWorkspaceSlug(slug); bad != "" {
		return httpx.E(400, "invalid", bad)
	}
	if jsLen(name) > 80 {
		return httpx.E(400, "invalid", "Name is up to 80 characters.")
	}
	if jsLen(desc) > 500 {
		return httpx.E(400, "invalid", "Description is up to 500 characters.")
	}
	taken := false
	if err := a.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM workspaces WHERE slug = $1) OR EXISTS (SELECT 1 FROM slug_history WHERE slug = $1)`, slug).Scan(&taken); err != nil {
		return err
	}
	if taken {
		return httpx.E(409, "conflict", "This slug is already taken.")
	}
	var row wsRow
	actor := access.TokenActor(t)
	meta := httpx.MetaFrom(r)
	err = store.Tx(ctx, a.pool, func(tx pgx.Tx) error {
		ws, err := store.One[wsRow](ctx, tx, `INSERT INTO workspaces (name, slug, description, visibility, created_by) VALUES ($1,$2,$3,$4,$5)
			RETURNING id, created_by, name, slug, description, visibility, require_review, 'owner'::text AS role`, name, slug, desc, vis, u.ID)
		if err != nil {
			return err
		}
		row = *ws
		if _, err := tx.Exec(ctx, `INSERT INTO members (workspace_id, user_id, role) VALUES ($1,$2,'owner')`, ws.ID, u.ID); err != nil {
			return err
		}
		if err := audit.Record(ctx, tx, audit.Event{WorkspaceID: &ws.ID, Actor: actor, Action: "workspace.create", EntityType: "workspace", EntityID: &ws.ID,
			After: map[string]any{"name": name, "slug": slug, "visibility": vis, "description": desc, "requireReview": ws.RequireReview}, Meta: meta}); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{WorkspaceID: &ws.ID, Actor: actor, Action: "member.add", EntityType: "member", EntityID: &u.ID,
			After: map[string]any{"email": u.Email, "role": "owner"}, Meta: meta})
	})
	if store.IsUniqueViolation(err) {
		return httpx.E(409, "conflict", "This slug is already taken.")
	}
	if err != nil {
		return err
	}
	if err := access.TouchToken(ctx, a.pool, t.ID); err != nil {
		return err
	}
	out, err := a.workspaceList(ctx, []wsRow{row})
	if err != nil {
		return err
	}
	httpx.JSON(w, 201, out["workspaces"].([]wsJSON)[0])
	return nil
}
