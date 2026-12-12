package review

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"regexp"
	"strings"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Review projects are always private: only members and project keys (or members' user-level keys) see anything.
// A project linked to a workspace (workspace_id) also admits that workspace's members and keys; see the
// review_access view (migration 0004) for the role mapping.

var Roles = []string{"owner", "reviewer", "viewer"}

var rank = map[string]int{"viewer": 1, "reviewer": 2, "owner": 3}

// RoleAtLeast: role "" (not a member) is never enough.
func RoleAtLeast(role, min string) bool { return role != "" && rank[role] >= rank[min] }

func IsRole(r string) bool { return rank[r] > 0 }

func FindProject(ctx context.Context, db store.DB, slug string) (*store.ReviewProject, error) {
	return store.One[store.ReviewProject](ctx, db, `SELECT * FROM review_projects WHERE slug = $1 LIMIT 1`, slug)
}

// GetRole returns the effective role (review member, or workspace member of a linked project) or "" for neither.
func GetRole(ctx context.Context, db store.DB, projectID, userID string) (string, error) {
	var role string
	err := db.QueryRow(ctx, `SELECT role FROM review_access WHERE project_id = $1 AND user_id = $2 LIMIT 1`, projectID, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return role, err
}

// RequireAccess is the web check for a signed-in user: member of at least minRole, else 404 so the
// project's existence is not revealed. The caller handles a missing session (login redirect or 401).
func RequireAccess(ctx context.Context, db store.DB, user *store.User, slug, minRole string) (*store.ReviewProject, string, error) {
	p, err := FindProject(ctx, db, slug)
	if err != nil {
		return nil, "", err
	}
	role := ""
	if p != nil {
		if role, err = GetRole(ctx, db, p.ID, user.ID); err != nil {
			return nil, "", err
		}
	}
	if p == nil || !RoleAtLeast(role, minRole) {
		return nil, "", httpx.E(404, "not_found", "Review project not found")
	}
	return p, role, nil
}

type UserProject struct {
	store.ReviewProject
	Role    string `db:"role"`
	Waiting int    `db:"waiting"` // documents with status submitted
}

// ListUserProjects returns the user's projects by name.
func ListUserProjects(ctx context.Context, db store.DB, userID string) ([]UserProject, error) {
	return store.All[UserProject](ctx, db, `SELECT p.*, m.role,
		(SELECT count(*)::int FROM review_documents d WHERE d.project_id = p.id AND d.status = 'submitted') AS waiting
		FROM review_access m JOIN review_projects p ON p.id = m.project_id WHERE m.user_id = $1 ORDER BY p.name`, userID)
}

// CountWaiting counts submitted documents across every project where the user can decide (owner or reviewer).
func CountWaiting(ctx context.Context, db store.DB, userID string) (int, error) {
	var n int
	err := db.QueryRow(ctx, `SELECT count(*)::int FROM review_documents d JOIN review_access m ON m.project_id = d.project_id
		WHERE m.user_id = $1 AND m.role IN ('owner','reviewer') AND d.status = 'submitted'`, userID).Scan(&n)
	return n, err
}

// LinkedProject returns the workspace's review project, creating it on first use with the workspace's name,
// slug (or slug-<id prefix> when that is taken or reserved) and self-approval setting. Access comes from
// workspace membership, so no review_members row is written.
func LinkedProject(ctx context.Context, db store.DB, ws *store.Workspace) (*store.ReviewProject, error) {
	const q = `SELECT * FROM review_projects WHERE workspace_id = $1`
	if p, err := store.One[store.ReviewProject](ctx, db, q, ws.ID); p != nil || err != nil {
		return p, err
	}
	base := strings.TrimRight(ws.Slug[:min(len(ws.Slug), 31)], "-")
	for _, slug := range []string{ws.Slug, base + "-" + ws.ID[:8]} {
		if validateSlug(slug) != "" {
			continue
		}
		// ON CONFLICT covers both a concurrent first use (workspace_id) and a taken slug.
		if _, err := db.Exec(ctx, `INSERT INTO review_projects (workspace_id, slug, name, allow_self_approval, created_by)
			VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, ws.ID, slug, ws.Name, ws.AllowSelfApproval, ws.CreatedBy); err != nil {
			return nil, err
		}
		if p, err := store.One[store.ReviewProject](ctx, db, q, ws.ID); p != nil || err != nil {
			return p, err
		}
	}
	return nil, errors.New("review: no free project slug for workspace " + ws.Slug)
}

func CreateProject(ctx context.Context, pool *pgxpool.Pool, user *store.User, slug, name string, meta httpx.Meta) (*store.ReviewProject, error) {
	slug = strings.ToLower(jsTrim(slug))
	if name = jsTrim(name); name == "" {
		name = slug
	}
	if bad := validateSlug(slug); bad != "" {
		return nil, invalid(bad)
	}
	if jsLen(name) > 100 {
		return nil, invalid("Name is too long (max 100 characters).")
	}
	var p *store.ReviewProject
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		var err error
		if p, err = store.One[store.ReviewProject](ctx, tx, `INSERT INTO review_projects (slug, name, created_by) VALUES ($1,$2,$3) RETURNING *`, slug, name, user.ID); err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `INSERT INTO review_members (project_id, user_id, role) VALUES ($1,$2,'owner')`, p.ID, user.ID); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{Actor: access.UserActor(user), Action: "review_project.create", EntityType: "review_project", EntityID: &p.ID,
			After: map[string]any{"slug": slug, "name": name}, Meta: meta})
	})
	if store.IsUniqueViolation(err) {
		return nil, httpx.E(409, "conflict", "A review project with this slug already exists.")
	}
	return p, err
}

// UpdateProject changes the fields that are set (nil = keep).
func UpdateProject(ctx context.Context, db store.DB, p *store.ReviewProject, by *store.User, name *string, allowSelfApproval *bool, meta httpx.Meta) (*store.ReviewProject, error) {
	if name != nil {
		n := jsTrim(*name)
		if n == "" || jsLen(n) > 100 {
			return nil, invalid("Name is required (max 100 characters).")
		}
		name = &n
	}
	u, err := store.One[store.ReviewProject](ctx, db, `UPDATE review_projects SET name = COALESCE($2, name), allow_self_approval = COALESCE($3, allow_self_approval)
		WHERE id = $1 RETURNING *`, p.ID, name, allowSelfApproval)
	if err != nil {
		return nil, err
	}
	err = audit.Record(ctx, db, audit.Event{Actor: access.UserActor(by), Action: "review_project.update", EntityType: "review_project", EntityID: &p.ID,
		Before: map[string]any{"name": p.Name, "allowSelfApproval": p.AllowSelfApproval},
		After:  map[string]any{"name": u.Name, "allowSelfApproval": u.AllowSelfApproval}, Meta: meta})
	return u, err
}

type Member struct {
	UserID   string  `db:"user_id" json:"userId"`
	Email    string  `db:"email" json:"email"`
	Name     string  `db:"name" json:"name"`
	Username *string `db:"username" json:"username"`
	Role     string  `db:"role" json:"role"`
}

func ListMembers(ctx context.Context, db store.DB, projectID string) ([]Member, error) {
	return store.All[Member](ctx, db, `SELECT u.id AS user_id, u.email, u.name, u.username, m.role
		FROM review_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY u.email`, projectID)
}

var emailRe = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)

func badRole(role string) error {
	if !IsRole(role) {
		return invalid("Choose a role.")
	}
	return nil
}

// AddMember adds an existing ATLAS user by email.
// shortcut: only people who have signed in to ATLAS once can be added (no email invites), add invites if teams need them.
func AddMember(ctx context.Context, db store.DB, p *store.ReviewProject, by *store.User, email, role string, meta httpx.Meta) error {
	if err := badRole(role); err != nil {
		return err
	}
	email = strings.ToLower(jsTrim(email))
	if !emailRe.MatchString(email) {
		return invalid("Enter a valid email.")
	}
	var userID string
	err := db.QueryRow(ctx, `SELECT id FROM users WHERE lower(email) = $1 LIMIT 1`, email).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return httpx.E(404, "not_found", "No ATLAS user with this email. They must sign in to ATLAS once first.")
	}
	if err != nil {
		return err
	}
	if cur, err := GetRole(ctx, db, p.ID, userID); err != nil {
		return err
	} else if cur != "" {
		return httpx.E(409, "conflict", "This person is already a member.")
	}
	if _, err := db.Exec(ctx, `INSERT INTO review_members (project_id, user_id, role) VALUES ($1,$2,$3)`, p.ID, userID, role); err != nil {
		return err
	}
	return audit.Record(ctx, db, audit.Event{Actor: access.UserActor(by), Action: "review_member.add", EntityType: "review_project", EntityID: &p.ID,
		After: map[string]any{"project": p.Slug, "email": email, "role": role}, Meta: meta})
}

// A project needs at least one owner.
func assertOwnerRemains(ctx context.Context, db store.DB, projectID, leavingUserID string) error {
	var n int
	if err := db.QueryRow(ctx, `SELECT count(*)::int FROM review_members WHERE project_id = $1 AND role = 'owner' AND user_id <> $2`, projectID, leavingUserID).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return invalid("A project needs at least one owner.")
	}
	return nil
}

func memberRole(ctx context.Context, db store.DB, projectID, userID string) (string, error) {
	if !access.IsUUID(userID) {
		return "", httpx.E(404, "not_found", "Member not found.")
	}
	before, err := GetRole(ctx, db, projectID, userID)
	if err == nil && before == "" {
		err = httpx.E(404, "not_found", "Member not found.")
	}
	return before, err
}

func SetMemberRole(ctx context.Context, db store.DB, p *store.ReviewProject, by *store.User, userID, role string, meta httpx.Meta) error {
	if err := badRole(role); err != nil {
		return err
	}
	before, err := memberRole(ctx, db, p.ID, userID)
	if err != nil {
		return err
	}
	if before == "owner" && role != "owner" {
		if err := assertOwnerRemains(ctx, db, p.ID, userID); err != nil {
			return err
		}
	}
	if _, err := db.Exec(ctx, `UPDATE review_members SET role = $3 WHERE project_id = $1 AND user_id = $2`, p.ID, userID, role); err != nil {
		return err
	}
	return audit.Record(ctx, db, audit.Event{Actor: access.UserActor(by), Action: "review_member.role", EntityType: "review_project", EntityID: &p.ID,
		Before: map[string]any{"userId": userID, "role": before}, After: map[string]any{"project": p.Slug, "userId": userID, "role": role}, Meta: meta})
}

func RemoveMember(ctx context.Context, db store.DB, p *store.ReviewProject, by *store.User, userID string, meta httpx.Meta) error {
	before, err := memberRole(ctx, db, p.ID, userID)
	if err != nil {
		return err
	}
	if before == "owner" {
		if err := assertOwnerRemains(ctx, db, p.ID, userID); err != nil {
			return err
		}
	}
	if _, err := db.Exec(ctx, `DELETE FROM review_members WHERE project_id = $1 AND user_id = $2`, p.ID, userID); err != nil {
		return err
	}
	return audit.Record(ctx, db, audit.Event{Actor: access.UserActor(by), Action: "review_member.remove", EntityType: "review_project", EntityID: &p.ID,
		Before: map[string]any{"project": p.Slug, "userId": userID, "role": before}, Meta: meta})
}

func ListProjectTokens(ctx context.Context, db store.DB, projectID string) ([]store.APIToken, error) {
	return store.All[store.APIToken](ctx, db, `SELECT * FROM api_tokens WHERE review_project_id = $1 ORDER BY created_at`, projectID)
}

// CreateProjectToken creates a key for this review project only and returns the raw key (shown once).
func CreateProjectToken(ctx context.Context, pool *pgxpool.Pool, p *store.ReviewProject, by *store.User, name string, scopes []string, meta httpx.Meta) (string, error) {
	name = jsTrim(name)
	if name == "" || jsLen(name) > 60 {
		return "", invalid("Name is required (up to 60 characters).")
	}
	var sc []string
	for _, s := range []string{"read", "write"} {
		for _, x := range scopes {
			if x == s {
				sc = append(sc, s)
				break
			}
		}
	}
	if len(sc) == 0 {
		return "", invalid("Choose at least one scope.")
	}
	if sc[0] != "read" {
		sc = append([]string{"read"}, sc...)
	}
	b := make([]byte, 30)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	raw := "at_" + base64.RawURLEncoding.EncodeToString(b)
	prefix := raw[:10]
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		var id string
		if err := tx.QueryRow(ctx, `INSERT INTO api_tokens (review_project_id, name, token_hash, prefix, scopes, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
			p.ID, name, access.SHA256(raw), prefix, sc, by.ID).Scan(&id); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{Actor: access.UserActor(by), Action: "token.create", EntityType: "api_token", EntityID: &id,
			After: map[string]any{"project": p.Slug, "name": name, "prefix": prefix, "scopes": sc}, Meta: meta})
	})
	if err != nil {
		return "", err
	}
	return raw, nil
}

func RevokeProjectToken(ctx context.Context, db store.DB, p *store.ReviewProject, by *store.User, id string, meta httpx.Meta) error {
	notFound := httpx.E(404, "not_found", "Token not found or already revoked.")
	if !access.IsUUID(id) {
		return notFound
	}
	t, err := store.One[store.APIToken](ctx, db, `UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND review_project_id = $2 AND revoked_at IS NULL RETURNING *`, id, p.ID)
	if err != nil {
		return err
	}
	if t == nil {
		return notFound
	}
	return audit.Record(ctx, db, audit.Event{Actor: access.UserActor(by), Action: "token.revoke", EntityType: "api_token", EntityID: &t.ID,
		Before: map[string]any{"project": p.Slug, "name": t.Name, "prefix": t.Prefix}, Meta: meta})
}

// shortcut: duplicate of wiki slug rules, use the wiki package once it lands.
var (
	slugRe        = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`)
	reservedSlugs = map[string]bool{}
)

func init() {
	for _, s := range strings.Fields(`api app admin login logout signup register invite accept-invite reset reset-password forgot-password
		settings account new static _next assets public healthz health status docs help about explore workspaces w u user users
		review reviews projects favicon.ico robots.txt sitemap.xml ATLAS`) {
		reservedSlugs[s] = true
	}
}

func validateSlug(slug string) string {
	if n := jsLen(slug); n < 3 || n > 40 {
		return "Slug must be 3 to 40 characters."
	}
	if !slugRe.MatchString(slug) || strings.Contains(slug, "--") {
		return "Use a-z, 0-9 and single hyphens; start and end with a letter or digit."
	}
	if reservedSlugs[slug] {
		return "This slug is reserved."
	}
	return ""
}
