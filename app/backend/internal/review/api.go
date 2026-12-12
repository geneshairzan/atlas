package review

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Auth is the caller of an /api/v1/review/{project}/... or /api/v1/w/{slug}/review/... route. Kind: "token" | "user".
type Auth struct {
	Project *store.ReviewProject
	Actor   audit.Actor
	Kind    string
	Role    string // "" for project keys
	Token   *store.APIToken
	User    *store.User
}

// URL is the human review page of a document.
func (a *Auth) URL(taskID string) string { return ReviewPath(a.Project.Slug, taskID) }

func hidden() error { return httpx.E(404, "not_found", "Review project not found") }

// ReviewToken reads the key from Authorization: Bearer <key>, or Basic <client_id:secret> (MCP OAuth
// clients, user-level keys only). nil = no key header (session or anonymous). Invalid or revoked = 401.
func ReviewToken(ctx context.Context, db store.DB, r *http.Request) (*store.APIToken, error) {
	authz := r.Header.Get("Authorization")
	var t *store.APIToken
	var err error
	if raw, ok := strings.CutPrefix(authz, "Bearer "); ok {
		t, err = access.TokenByHash(ctx, db, strings.TrimSpace(raw))
	} else if b64, ok := strings.CutPrefix(authz, "Basic "); ok {
		t, err = access.TokenByBasic(ctx, db, b64)
	} else {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if t == nil || t.RevokedAt != nil {
		return nil, httpx.E(401, "unauthorized", "Invalid token")
	}
	return t, nil
}

// ReviewAuth authenticates a project route (scope "read" or "write") and applies the rate limit:
//   - project key: this project only
//   - workspace key (not group-scoped): the project linked to its workspace only
//   - user-level key: projects where its owner has a role; write needs reviewer or owner
//   - session: users with a role; write needs reviewer or owner
//
// Role = review member or, for a linked project, workspace member (GetRole). Workspace keys on any other
// project 403; anonymous 401; unknown project and no access both 404.
func ReviewAuth(ctx context.Context, db store.DB, r *http.Request, slug, scope string) (*Auth, error) {
	return authorize(ctx, db, r, scope, func(string, string) (*store.ReviewProject, error) { return FindProject(ctx, db, slug) })
}

// WorkspaceReviewAuth is ReviewAuth for the review project linked to workspace wsSlug. The project is created
// on first use only for a caller with access to the workspace (its key, or a member's key or session).
func WorkspaceReviewAuth(ctx context.Context, db store.DB, r *http.Request, wsSlug, scope string) (*Auth, error) {
	return authorize(ctx, db, r, scope, func(tokenWS, userID string) (*store.ReviewProject, error) {
		ws, _, err := access.FindWorkspaceBySlug(ctx, db, wsSlug)
		if err != nil || ws == nil {
			return nil, err
		}
		ok := tokenWS == ws.ID
		if !ok && userID != "" {
			role, err := access.GetRole(ctx, db, ws.ID, userID)
			if err != nil {
				return nil, err
			}
			ok = role != ""
		}
		if !ok {
			return store.One[store.ReviewProject](ctx, db, `SELECT * FROM review_projects WHERE workspace_id = $1`, ws.ID)
		}
		return LinkedProject(ctx, db, ws)
	})
}

// find gets the caller's workspace key workspace id and user id ("" when not applicable).
func authorize(ctx context.Context, db store.DB, r *http.Request, scope string, find func(tokenWS, userID string) (*store.ReviewProject, error)) (*Auth, error) {
	t, err := ReviewToken(ctx, db, r)
	if err != nil {
		return nil, err
	}
	if t != nil {
		// Node counts the key against the limit before any access check.
		if err := httpx.EnforceLimit(scope, "token:"+t.ID); err != nil {
			return nil, err
		}
		wsKey := t.ReviewProjectID == nil && t.UserID == nil
		if wsKey && t.GroupScope != nil {
			return nil, httpx.E(403, "forbidden", "Group-scoped workspace tokens cannot access review")
		}
		tokenWS, userID := "", ""
		if wsKey && t.WorkspaceID != nil {
			tokenWS = *t.WorkspaceID
		} else if t.UserID != nil {
			userID = *t.UserID
		}
		p, err := find(tokenWS, userID)
		if err != nil {
			return nil, err
		}
		if p == nil {
			return nil, hidden()
		}
		role := ""
		if wsKey {
			if p.WorkspaceID == nil {
				return nil, httpx.E(403, "forbidden", "Workspace tokens cannot access review")
			}
			if t.WorkspaceID == nil || *t.WorkspaceID != *p.WorkspaceID {
				return nil, hidden()
			}
		} else if t.ReviewProjectID != nil {
			if *t.ReviewProjectID != p.ID {
				return nil, hidden()
			}
		} else {
			if role, err = GetRole(ctx, db, p.ID, *t.UserID); err != nil {
				return nil, err
			}
			if role == "" {
				return nil, hidden()
			}
			if scope == "write" && !RoleAtLeast(role, "reviewer") {
				return nil, httpx.E(403, "forbidden", "Your role in this review project cannot write with a key")
			}
		}
		if !t.HasScope(scope) {
			return nil, httpx.E(403, "forbidden", "Token lacks '"+scope+"' scope")
		}
		if err := access.TouchToken(ctx, db, t.ID); err != nil {
			return nil, err
		}
		return &Auth{Project: p, Actor: access.TokenActor(t), Kind: "token", Role: role, Token: t}, nil
	}

	u, err := access.SessionUser(ctx, db, r)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return nil, httpx.E(401, "unauthorized", "Authentication required")
	}
	if err := httpx.EnforceLimit(scope, "ip:"+httpx.MetaFrom(r).IPOr()); err != nil {
		return nil, err
	}
	p, err := find("", u.ID)
	if err != nil {
		return nil, err
	}
	role := ""
	if p != nil {
		if role, err = GetRole(ctx, db, p.ID, u.ID); err != nil {
			return nil, err
		}
	}
	if p == nil || role == "" {
		return nil, hidden()
	}
	if scope == "write" && !RoleAtLeast(role, "reviewer") {
		return nil, httpx.E(403, "forbidden", "Viewers cannot submit")
	}
	return &Auth{Project: p, Actor: access.UserActor(u), Kind: "user", Role: role, User: u}, nil
}

// Register adds the review API routes. Submit only: decisions are human-only (UI endpoints).
func Register(mux *http.ServeMux, pool *pgxpool.Pool) {
	h := handlers{pool}
	mux.Handle("GET /api/v1/review/projects", httpx.Handle(h.projects))
	mux.Handle("GET /api/v1/review/{project}/items", httpx.Handle(h.list))
	mux.Handle("POST /api/v1/review/{project}/items", httpx.Handle(h.submit))
	mux.Handle("GET /api/v1/review/{project}/items/{taskId}", httpx.Handle(h.item))
	mux.Handle("GET /api/v1/review/{project}/rfcs/{number}", httpx.Handle(h.rfc))
	// The same review, reached through the workspace it is linked to.
	mux.Handle("GET /api/v1/w/{slug}/review/items", httpx.Handle(h.list))
	mux.Handle("POST /api/v1/w/{slug}/review/items", httpx.Handle(h.submit))
	mux.Handle("GET /api/v1/w/{slug}/review/items/{taskId}", httpx.Handle(h.item))
	mux.Handle("GET /api/v1/w/{slug}/review/rfcs/{number}", httpx.Handle(h.rfc))
}

type handlers struct{ pool *pgxpool.Pool }

func (h handlers) auth(r *http.Request, scope string) (*Auth, error) {
	if ws := r.PathValue("slug"); ws != "" {
		return WorkspaceReviewAuth(r.Context(), h.pool, r, ws, scope)
	}
	return ReviewAuth(r.Context(), h.pool, r, r.PathValue("project"), scope)
}

type projectJSON struct {
	Slug    string  `json:"slug"`
	Name    string  `json:"name"`
	Role    *string `json:"role"`
	Waiting *int    `json:"waiting"`
	WebURL  string  `json:"web_url"`
}

// projects: a project key sees its project; a user-level key or session sees the user's projects.
// No scope check and no rate limit, as in Node.
func (h handlers) projects(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	t, err := ReviewToken(ctx, h.pool, r)
	if err != nil {
		return err
	}
	var userID string
	switch {
	case t != nil && t.ReviewProjectID != nil:
		p, err := store.One[store.ReviewProject](ctx, h.pool, `SELECT * FROM review_projects WHERE id = $1`, *t.ReviewProjectID)
		if err != nil {
			return err
		}
		httpx.JSON(w, 200, map[string]any{"projects": []projectJSON{{Slug: p.Slug, Name: p.Name, WebURL: ProjectPath(p.Slug)}}})
		return nil
	case t != nil && t.UserID == nil:
		// Workspace key: its workspace's linked project.
		ws, err := store.One[store.Workspace](ctx, h.pool, `SELECT * FROM workspaces WHERE id = $1 AND deleted_at IS NULL`, *t.WorkspaceID)
		if err != nil {
			return err
		}
		if ws == nil || t.GroupScope != nil {
			return httpx.E(403, "forbidden", "This workspace token cannot access review")
		}
		p, err := LinkedProject(ctx, h.pool, ws)
		if err != nil {
			return err
		}
		httpx.JSON(w, 200, map[string]any{"projects": []projectJSON{{Slug: p.Slug, Name: p.Name, WebURL: ProjectPath(p.Slug)}}})
		return nil
	case t != nil:
		userID = *t.UserID
	default:
		u, err := access.SessionUser(ctx, h.pool, r)
		if err != nil {
			return err
		}
		if u == nil {
			return httpx.E(401, "unauthorized", "Authentication required")
		}
		userID = u.ID
	}
	rows, err := ListUserProjects(ctx, h.pool, userID)
	if err != nil {
		return err
	}
	out := make([]projectJSON, 0, len(rows))
	for i := range rows {
		x := &rows[i]
		out = append(out, projectJSON{Slug: x.Slug, Name: x.Name, Role: &x.Role, Waiting: &x.Waiting, WebURL: ProjectPath(x.Slug)})
	}
	httpx.JSON(w, 200, map[string]any{"projects": out})
	return nil
}

// list: query status, kind, rfc_no (the RFC and tasks referencing it). Newest first, max 200.
func (h handlers) list(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	a, err := h.auth(r, "read")
	if err != nil {
		return err
	}
	q := r.URL.Query()
	f := Filter{Status: q.Get("status"), Kind: q.Get("kind")}
	if f.Status != "" && !contains(Statuses, f.Status) {
		return invalid("status must be one of " + strings.Join(Statuses, ", "))
	}
	if f.Kind != "" && f.Kind != "task" && f.Kind != "rfc" {
		return invalid("kind must be task or rfc")
	}
	if s := q.Get("rfc_no"); s != "" {
		if f.RfcNo, err = positiveInt(s, "rfc_no must be a positive integer"); err != nil {
			return err
		}
	}
	rows, err := List(ctx, h.pool, a.Project.ID, f, 200)
	if err != nil {
		return err
	}
	out := make([]ListItemJSON, 0, len(rows))
	for i := range rows {
		out = append(out, ListToJSON(&rows[i], a.URL(rows[i].TaskID)))
	}
	httpx.JSON(w, 200, map[string]any{"reviews": out})
	return nil
}

// submit: body {task_id, content, kind?, rfc_no?}. Same task_id = whole document replaced as a new revision.
func (h handlers) submit(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	a, err := h.auth(r, "write")
	if err != nil {
		return err
	}
	if a.Kind == "user" {
		if err := httpx.AssertSameOrigin(r); err != nil {
			return err
		}
	}
	if !strings.Contains(r.Header.Get("Content-Type"), "application/json") {
		return httpx.E(415, "unsupported_media_type", "Content-Type must be application/json")
	}
	var body any
	raw, err := io.ReadAll(r.Body)
	if err != nil || json.Unmarshal(raw, &body) != nil {
		return invalid("Body is not valid JSON")
	}
	res, err := Submit(ctx, h.pool, a.Project, a.Actor, body, httpx.MetaFrom(r))
	if err != nil {
		return err
	}
	v, err := Load(ctx, h.pool, a.Project.ID, Key{ID: res.Doc.ID}, false)
	if err != nil {
		return err
	}
	status := 200
	if res.Created {
		status = 201
	}
	httpx.JSON(w, status, struct {
		ItemJSON
		RevisionCreated bool `json:"revision_created"`
	}{ToJSON(v, a.URL(v.Doc.TaskID), false, false), res.RevisionCreated})
	return nil
}

// item: status, decision, comments and current content. ?history=1 adds every decision.
func (h handlers) item(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	a, err := h.auth(r, "read")
	if err != nil {
		return err
	}
	v, err := Load(ctx, h.pool, a.Project.ID, Key{TaskID: r.PathValue("taskId")}, false)
	if err != nil {
		return err
	}
	if v == nil {
		return httpx.E(404, "not_found", "Document not found")
	}
	_, history := r.URL.Query()["history"]
	httpx.JSON(w, 200, ToJSON(v, a.URL(v.Doc.TaskID), true, history))
	return nil
}

// rfc: look an RFC up by number: "7", "0007" or "RFC-0007". The number is checked before auth, as in Node.
func (h handlers) rfc(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	n, err := positiveInt(r.PathValue("number"), "RFC number must be a positive integer")
	if err != nil {
		return err
	}
	a, err := h.auth(r, "read")
	if err != nil {
		return err
	}
	v, err := Load(ctx, h.pool, a.Project.ID, Key{RfcNo: n}, false)
	if err != nil {
		return err
	}
	if v == nil {
		return httpx.E(404, "not_found", "RFC not found")
	}
	_, history := r.URL.Query()["history"]
	httpx.JSON(w, 200, ToJSON(v, a.URL(v.Doc.TaskID), true, history))
	return nil
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

var (
	rfcPrefix = regexp.MustCompile(`(?i)^rfc-`)
	jsDecimal = regexp.MustCompile(`^[+-]?(?:Infinity|(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?)$`)
	jsRadix   = regexp.MustCompile(`^0([xXoObB])([0-9a-fA-F]+)$`)
)

// positiveInt is Node's Number(s.replace(/^rfc-/i, "")) followed by Number.isInteger(n) && n >= 1.
// Beyond int4, Node's query failed in Postgres (500); this returns a plain error, also a 500.
func positiveInt(s, msg string) (int, error) {
	t := jsTrim(rfcPrefix.ReplaceAllString(s, ""))
	f := math.NaN()
	if m := jsRadix.FindStringSubmatch(t); m != nil {
		base := map[byte]int{'x': 16, 'o': 8, 'b': 2}[strings.ToLower(m[1])[0]]
		if u, err := strconv.ParseUint(m[2], base, 64); err == nil {
			f = float64(u)
		} else if errors.Is(err, strconv.ErrRange) {
			f = math.MaxFloat64
		}
	} else if jsDecimal.MatchString(t) {
		f, _ = strconv.ParseFloat(t, 64)
	}
	if math.IsNaN(f) || math.IsInf(f, 0) || f != math.Trunc(f) || f < 1 {
		return 0, invalid(msg)
	}
	if f > math.MaxInt32 {
		return 0, errors.New("review: number out of int4 range")
	}
	return int(f), nil
}
