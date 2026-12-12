// Package access resolves who is calling (session cookie or API key) and what they may do.
// Port of app/frontend/src/lib/auth.ts (session read) and app/frontend/src/lib/access.ts.
package access

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"strings"
	"time"

	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
)

const SessionCookie = "atlas_session"

func SHA256(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

var roleRank = map[string]int{"viewer": 1, "reviewer": 2, "admin": 3, "owner": 4}

// RoleAtLeast: role "" (not a member) is never enough.
func RoleAtLeast(role, min string) bool { return role != "" && roleRank[role] >= roleRank[min] }

func UserActor(u *store.User) audit.Actor {
	return audit.Actor{Type: "user", ID: &u.ID, Label: u.Email}
}

func TokenActor(t *store.APIToken) audit.Actor {
	return audit.Actor{Type: "token", ID: &t.ID, Label: "token:" + t.Name}
}

// SessionUser returns the signed-in user or nil. Touches last_seen_at at most once per 5 minutes.
func SessionUser(ctx context.Context, db store.DB, r *http.Request) (*store.User, error) {
	c, err := r.Cookie(SessionCookie)
	if err != nil || c.Value == "" {
		return nil, nil
	}
	id := SHA256(c.Value)
	type row struct {
		store.User
		LastSeenAt *time.Time `db:"last_seen_at"`
	}
	res, err := store.One[row](ctx, db, `SELECT u.*, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.id = $1 AND s.expires_at > now() LIMIT 1`, id)
	if err != nil || res == nil {
		return nil, err
	}
	if res.LastSeenAt == nil || time.Since(*res.LastSeenAt) > 5*time.Minute {
		if _, err := db.Exec(ctx, `UPDATE sessions SET last_seen_at = now() WHERE id = $1`, id); err != nil {
			return nil, err
		}
	}
	return &res.User, nil
}

// FindWorkspaceBySlug returns the live workspace, or nil plus the current slug when slug is an old one.
func FindWorkspaceBySlug(ctx context.Context, db store.DB, slug string) (*store.Workspace, string, error) {
	ws, err := store.One[store.Workspace](ctx, db, `SELECT * FROM workspaces WHERE slug = $1 AND deleted_at IS NULL LIMIT 1`, slug)
	if err != nil || ws != nil {
		return ws, "", err
	}
	var to string
	err = db.QueryRow(ctx, `SELECT w.slug FROM slug_history h JOIN workspaces w ON w.id = h.workspace_id
		WHERE h.slug = $1 AND w.deleted_at IS NULL LIMIT 1`, slug).Scan(&to)
	if err != nil && !isNoRows(err) {
		return nil, "", err
	}
	return nil, to, nil
}

// GetRole returns the member role or "" for a non-member.
func GetRole(ctx context.Context, db store.DB, workspaceID, userID string) (string, error) {
	var role string
	err := db.QueryRow(ctx, `SELECT role FROM members WHERE workspace_id = $1 AND user_id = $2 LIMIT 1`, workspaceID, userID).Scan(&role)
	if isNoRows(err) {
		return "", nil
	}
	return role, err
}

// APIAuth is the result of AuthenticateAPI. Kind: "token" | "user" | "anonymous".
type APIAuth struct {
	Kind      string
	Workspace *store.Workspace
	Token     *store.APIToken // kind token
	User      *store.User     // kind user
	UserID    *string         // kind token: owner of a user-level key; nil for workspace tokens
	Role      string          // effective role ("" for workspace tokens and anonymous)
	Actor     audit.Actor
}

// TokenByBearer looks up an unrevoked-or-revoked key by raw value (caller checks revoked_at).
func TokenByHash(ctx context.Context, db store.DB, raw string) (*store.APIToken, error) {
	return store.One[store.APIToken](ctx, db, `SELECT * FROM api_tokens WHERE token_hash = $1 LIMIT 1`, SHA256(raw))
}

// TokenByBasic resolves "Basic base64(client_id:secret)" (MCP OAuth clients; user-level keys only).
// Returns nil when the id is unknown, the key is not user-level, or the secret does not match.
func TokenByBasic(ctx context.Context, db store.DB, b64 string) (*store.APIToken, error) {
	dec, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	id, secret, ok := strings.Cut(string(dec), ":")
	if !ok || !isUUID(id) {
		return nil, nil
	}
	t, err := store.One[store.APIToken](ctx, db, `SELECT * FROM api_tokens WHERE id = $1 LIMIT 1`, id)
	if err != nil || t == nil {
		return nil, err
	}
	if t.UserID == nil || SHA256(secret) != t.TokenHash {
		return nil, nil
	}
	return t, nil
}

func TouchToken(ctx context.Context, db store.DB, id string) error {
	_, err := db.Exec(ctx, `UPDATE api_tokens SET last_used_at = now() WHERE id = $1`, id)
	return err
}

// AuthenticateAPI authenticates an /api/v1/w/{slug}/... request (no rate limit; see Authenticate).
// Bearer key (workspace key for this workspace, or user-level key whose owner is a member), Basic
// client credentials (user-level), or session cookie. Anonymous only reads public workspaces.
// Private workspace without access is always 404.
func AuthenticateAPI(ctx context.Context, db store.DB, r *http.Request, slug, scope string) (*APIAuth, error) {
	ws, _, err := FindWorkspaceBySlug(ctx, db, slug)
	if err != nil {
		return nil, err
	}
	if ws == nil {
		return nil, httpx.E(404, "not_found", "Workspace not found")
	}
	private := ws.Visibility == "private"
	hide := func(status int, code, msg string) error {
		if private {
			return httpx.E(404, "not_found", "Workspace not found")
		}
		return httpx.E(status, code, msg)
	}
	authz := r.Header.Get("Authorization")

	if b64, ok := strings.CutPrefix(authz, "Basic "); ok {
		t, err := TokenByBasicAny(ctx, db, b64)
		if err != nil {
			return nil, err
		}
		if t == nil || t.RevokedAt != nil || t.UserID == nil {
			return nil, hide(401, "unauthorized", "Invalid client credentials")
		}
		role, err := GetRole(ctx, db, ws.ID, *t.UserID)
		if err != nil {
			return nil, err
		}
		if role == "" {
			return nil, hide(401, "unauthorized", "This client does not have access to this workspace")
		}
		if scope == "write" && !RoleAtLeast(role, "admin") {
			return nil, httpx.E(403, "forbidden", "Your role in this workspace cannot write with a key")
		}
		if !t.HasScope(scope) {
			return nil, httpx.E(403, "forbidden", "Token lacks '"+scope+"' scope")
		}
		if err := TouchToken(ctx, db, t.ID); err != nil {
			return nil, err
		}
		return &APIAuth{Kind: "token", Workspace: ws, Token: t, UserID: t.UserID, Role: role, Actor: TokenActor(t)}, nil
	}

	if raw, ok := strings.CutPrefix(authz, "Bearer "); ok {
		t, err := TokenByHash(ctx, db, strings.TrimSpace(raw))
		if err != nil {
			return nil, err
		}
		if t == nil || t.RevokedAt != nil {
			return nil, hide(401, "unauthorized", "Invalid token")
		}
		var role string
		var userID *string
		switch {
		case t.WorkspaceID != nil:
			if *t.WorkspaceID != ws.ID {
				return nil, hide(401, "unauthorized", "Invalid token")
			}
		case t.UserID != nil:
			userID = t.UserID
			if role, err = GetRole(ctx, db, ws.ID, *t.UserID); err != nil {
				return nil, err
			}
			if role == "" {
				return nil, hide(401, "unauthorized", "This key does not have access to this workspace")
			}
			if scope == "write" && !RoleAtLeast(role, "admin") {
				return nil, httpx.E(403, "forbidden", "Your role in this workspace cannot write with a key")
			}
		default:
			return nil, hide(401, "unauthorized", "Invalid token")
		}
		if !t.HasScope(scope) {
			return nil, httpx.E(403, "forbidden", "Token lacks '"+scope+"' scope")
		}
		if err := TouchToken(ctx, db, t.ID); err != nil {
			return nil, err
		}
		return &APIAuth{Kind: "token", Workspace: ws, Token: t, UserID: userID, Role: role, Actor: TokenActor(t)}, nil
	}

	u, err := SessionUser(ctx, db, r)
	if err != nil {
		return nil, err
	}
	if u != nil {
		role, err := GetRole(ctx, db, ws.ID, u.ID)
		if err != nil {
			return nil, err
		}
		if role != "" {
			return &APIAuth{Kind: "user", Workspace: ws, User: u, Role: role, Actor: UserActor(u)}, nil
		}
	}
	if scope == "read" && !private {
		return &APIAuth{Kind: "anonymous", Workspace: ws}, nil
	}
	if private {
		return nil, httpx.E(404, "not_found", "Workspace not found")
	}
	if u != nil {
		return nil, httpx.E(403, "forbidden", "Not a member of this workspace")
	}
	return nil, httpx.E(401, "unauthorized", "Authentication required")
}

// TokenByBasicAny is the workspace-API variant: the Node code looked the id up without a UUID check
// and treated a bad secret like an unknown key. Returns nil when not valid.
func TokenByBasicAny(ctx context.Context, db store.DB, b64 string) (*store.APIToken, error) {
	dec, _ := base64.StdEncoding.DecodeString(strings.TrimSpace(b64))
	id, secret, _ := strings.Cut(string(dec), ":")
	if !isUUID(id) {
		return nil, nil // Postgres would reject a non-uuid id; Node surfaced that as a 500, here it is "invalid"
	}
	t, err := store.One[store.APIToken](ctx, db, `SELECT * FROM api_tokens WHERE id = $1 LIMIT 1`, id)
	if err != nil || t == nil {
		return nil, err
	}
	if SHA256(secret) != t.TokenHash {
		return nil, nil
	}
	return t, nil
}

// Authenticate is AuthenticateAPI plus the rate limit: per key for key calls, per client IP otherwise.
func Authenticate(ctx context.Context, db store.DB, r *http.Request, slug, scope string) (*APIAuth, error) {
	a, err := AuthenticateAPI(ctx, db, r, slug, scope)
	if err != nil {
		return nil, err
	}
	key := "ip:" + httpx.MetaFrom(r).IPOr()
	if a.Kind == "token" {
		key = "token:" + a.Token.ID
	}
	if err := httpx.EnforceLimit(scope, key); err != nil {
		return nil, err
	}
	return a, nil
}

// TokenAllowsGroup applies a key's group restriction (nil = all groups, "" = root).
func (a *APIAuth) TokenAllowsGroup(group *string) bool {
	if a.Kind != "token" || a.Token.GroupScope == nil {
		return true
	}
	g := ""
	if group != nil {
		g = *group
	}
	for _, s := range a.Token.GroupScope {
		if s == g {
			return true
		}
	}
	return false
}

func (a *APIAuth) HasGroupScope() bool { return a.Kind == "token" && a.Token.GroupScope != nil }

// PathGroup: "group/folder/page" -> "group"; "page" -> nil (root).
func PathGroup(path string) *string {
	if i := strings.IndexByte(path, '/'); i > 0 {
		g := path[:i]
		return &g
	}
	return nil
}

func (a *APIAuth) CanSeePath(path string) bool { return a.TokenAllowsGroup(PathGroup(path)) }

// RequireIdentified: members or keys only (no anonymous).
func (a *APIAuth) RequireIdentified() error {
	if a.Kind == "anonymous" {
		return httpx.E(401, "unauthorized", "Authentication required")
	}
	return nil
}

// AssertSameOrigin applies the CSRF check to cookie-authenticated calls only.
func (a *APIAuth) AssertSameOrigin(r *http.Request) error {
	if a.Kind != "user" {
		return nil
	}
	return httpx.AssertSameOrigin(r)
}
