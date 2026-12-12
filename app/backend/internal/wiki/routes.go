package wiki

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/files"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/meta"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Register adds the Documents API (/api/v1/workspaces and /api/v1/w/{slug}/...).
func Register(mux *http.ServeMux, pool *pgxpool.Pool) {
	a := &api{pool}
	h := func(pattern string, fn func(http.ResponseWriter, *http.Request) error) {
		mux.HandleFunc(pattern, httpx.Handle(fn))
	}
	h("GET /api/v1/workspaces", a.workspaces)
	h("POST /api/v1/workspaces", a.createWorkspace)
	h("GET /api/v1/w/{slug}", a.info)
	h("GET /api/v1/w/{slug}/tree", a.tree)
	h("GET /api/v1/w/{slug}/pages/{path...}", a.page)
	h("GET /api/v1/w/{slug}/search", a.search)
	h("GET /api/v1/w/{slug}/changesets", a.listChangesets)
	h("POST /api/v1/w/{slug}/changesets", a.postChangeset)
	h("GET /api/v1/w/{slug}/changesets/{number}", a.changeset)
	h("POST /api/v1/w/{slug}/attachments", a.upload)
	h("GET /api/v1/w/{slug}/attachments/{id}", a.attachment)
	h("GET /api/v1/w/{slug}/attachments/{id}/raw", a.attachmentRaw)
	h("GET /api/v1/w/{slug}/audit", a.audit)
}

type api struct{ pool *pgxpool.Pool }

func (a *api) auth(r *http.Request, scope string) (*access.APIAuth, error) {
	return access.Authenticate(r.Context(), a.pool, r, r.PathValue("slug"), scope)
}

// ---- /api/v1/workspaces ----

type wsRow struct {
	ID            string  `db:"id"`
	CreatedBy     *string `db:"created_by"`
	Name          string  `db:"name"`
	Slug          string  `db:"slug"`
	Description   string  `db:"description"`
	Visibility    string  `db:"visibility"`
	RequireReview bool    `db:"require_review"`
	Role          *string `db:"role"`
}

type wsJSON struct {
	Name          string  `json:"name"`
	Slug          string  `json:"slug"`
	Owner         *string `json:"owner"`
	Description   string  `json:"description"`
	Visibility    string  `json:"visibility"`
	RequireReview bool    `json:"require_review"`
	Role          *string `json:"role"`
	BuildID       string  `json:"build_id"`
	APIURL        string  `json:"api_url"`
	WebURL        string  `json:"web_url"`
}

func (a *api) workspaceList(ctx context.Context, rows []wsRow) (map[string]any, error) {
	out := []wsJSON{}
	for _, w := range rows {
		owner, err := OwnerUsername(ctx, a.pool, w.ID, w.CreatedBy)
		if err != nil {
			return nil, err
		}
		out = append(out, wsJSON{w.Name, w.Slug, owner, w.Description, w.Visibility, w.RequireReview, w.Role, meta.BuildID, "/api/v1/w/" + w.Slug, WorkspacePath(owner, w.Slug)})
	}
	return map[string]any{"workspaces": out}, nil
}

const memberWorkspaces = `SELECT w.id, w.created_by, w.name, w.slug, w.description, w.visibility, w.require_review, m.role::text AS role
	FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = $1 AND w.deleted_at IS NULL ORDER BY w.name`

// workspaces lists what the caller can reach: a workspace key its workspace, a user key or session
// every workspace of the user. No rate limit and no Basic auth (as in Node).
func (a *api) workspaces(w http.ResponseWriter, r *http.Request) error {
	ctx := r.Context()
	if raw, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
		t, err := access.TokenByHash(ctx, a.pool, strings.TrimSpace(raw))
		if err != nil {
			return err
		}
		if t == nil || t.RevokedAt != nil {
			return httpx.E(401, "unauthorized", "Invalid key")
		}
		if !t.HasScope("read") {
			return httpx.E(403, "forbidden", "Key lacks 'read' scope")
		}
		var rows []wsRow
		if t.WorkspaceID != nil {
			if rows, err = store.All[wsRow](ctx, a.pool, `SELECT id, created_by, name, slug, description, visibility, require_review, NULL::text AS role
				FROM workspaces WHERE id = $1 AND deleted_at IS NULL LIMIT 1`, *t.WorkspaceID); err != nil {
				return err
			}
			if len(rows) == 0 {
				return httpx.E(404, "not_found", "Workspace not found")
			}
		} else {
			if t.UserID == nil {
				return httpx.E(401, "unauthorized", "Invalid key")
			}
			if rows, err = store.All[wsRow](ctx, a.pool, memberWorkspaces, *t.UserID); err != nil {
				return err
			}
		}
		if err := access.TouchToken(ctx, a.pool, t.ID); err != nil {
			return err
		}
		body, err := a.workspaceList(ctx, rows)
		if err != nil {
			return err
		}
		httpx.JSON(w, 200, body)
		return nil
	}
	u, err := access.SessionUser(ctx, a.pool, r)
	if err != nil {
		return err
	}
	if u == nil {
		return httpx.E(401, "unauthorized", "Authentication required")
	}
	rows, err := store.All[wsRow](ctx, a.pool, memberWorkspaces, u.ID)
	if err != nil {
		return err
	}
	body, err := a.workspaceList(ctx, rows)
	if err != nil {
		return err
	}
	httpx.JSON(w, 200, body)
	return nil
}

// ---- reads ----

func (a *api) info(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	ctx, ws := r.Context(), auth.Workspace
	// schema and index live in root: hidden from tokens restricted to other groups.
	var schemaRev, indexRev *string
	if auth.TokenAllowsGroup(nil) {
		for _, x := range []struct {
			path string
			dst  **string
		}{{"schema", &schemaRev}, {"index", &indexRev}} {
			lp, err := GetLivePage(ctx, a.pool, ws.ID, x.path)
			if err != nil {
				return err
			}
			if lp != nil {
				*x.dst = &lp.Revision.ID
			}
		}
	}
	owner, err := OwnerUsername(ctx, a.pool, ws.ID, ws.CreatedBy)
	if err != nil {
		return err
	}
	var acc any
	switch auth.Kind {
	case "token":
		acc = struct {
			Kind   string   `json:"kind"`
			Scopes []string `json:"scopes"`
			Groups []string `json:"groups"`
		}{"token", auth.Token.Scopes, auth.Token.GroupScope}
	case "user":
		acc = struct {
			Kind string `json:"kind"`
			Role string `json:"role"`
		}{"user", auth.Role}
	default:
		acc = struct {
			Kind string `json:"kind"`
		}{"anonymous"}
	}
	httpx.JSON(w, 200, struct {
		Name           string  `json:"name"`
		Slug           string  `json:"slug"`
		Owner          *string `json:"owner"`
		Description    string  `json:"description"`
		Visibility     string  `json:"visibility"`
		RequireReview  bool    `json:"require_review"`
		SchemaRevision *string `json:"schema_revision"`
		IndexRevision  *string `json:"index_revision"`
		BuildID        string  `json:"build_id"`
		WebURL         string  `json:"web_url"`
		Access         any     `json:"access"`
	}{ws.Name, ws.Slug, owner, ws.Description, ws.Visibility, ws.RequireReview, schemaRev, indexRev, meta.BuildID, WorkspacePath(owner, ws.Slug), acc})
	return nil
}

type treePageJSON struct {
	Path       string  `db:"path" json:"path"`
	Slug       string  `db:"slug" json:"slug"`
	Title      string  `db:"title" json:"title"`
	IsIndex    bool    `db:"-" json:"is_index"`
	RevisionID *string `db:"revision_id" json:"revision_id"`
	Number     int     `db:"number" json:"number"`
	UpdatedAt  string  `db:"-" json:"updated_at"`
}

func (a *api) tree(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	ctx, wsID := r.Context(), auth.Workspace.ID
	gs, err := store.All[Group](ctx, a.pool, `SELECT * FROM groups WHERE workspace_id = $1 ORDER BY position, name`, wsID)
	if err != nil {
		return err
	}
	type row struct {
		treePageJSON
		GroupID *string   `db:"group_id"`
		Updated time.Time `db:"updated_at"`
	}
	ps, err := store.All[row](ctx, a.pool, `SELECT p.path, p.slug, p.title, p.group_id, p.head_revision_id AS revision_id, r.number, p.updated_at
		FROM pages p JOIN revisions r ON r.id = p.head_revision_id WHERE p.workspace_id = $1 AND p.deleted_at IS NULL ORDER BY p.path`, wsID)
	if err != nil {
		return err
	}
	pagesOf := func(groupID *string) []treePageJSON {
		out := []treePageJSON{}
		for _, p := range ps {
			if deref(p.GroupID) == deref(groupID) && (p.GroupID == nil) == (groupID == nil) {
				j := p.treePageJSON
				j.IsIndex, j.UpdatedAt = p.Slug == "index", httpx.ISO(p.Updated)
				out = append(out, j)
			}
		}
		return out
	}
	type groupJSON struct {
		Slug        string         `json:"slug"`
		Name        string         `json:"name"`
		Description string         `json:"description"`
		Pages       []treePageJSON `json:"pages"`
	}
	groups := []groupJSON{}
	for _, g := range gs {
		if auth.TokenAllowsGroup(&g.Slug) {
			groups = append(groups, groupJSON{g.Slug, g.Name, g.Description, pagesOf(&g.ID)})
		}
	}
	root := []treePageJSON{}
	if auth.TokenAllowsGroup(nil) {
		root = pagesOf(nil)
	}
	httpx.JSON(w, 200, map[string]any{"root": map[string]any{"pages": root}, "groups": groups})
	return nil
}

var (
	digitsRe = regexp.MustCompile(`^\d+$`)
	revIDRe  = regexp.MustCompile(`^(?i)[0-9a-f-]{36}$`)
)

func decodeSegs(segs []string) (string, error) {
	out := make([]string, len(segs))
	for i, s := range segs {
		d, err := url.PathUnescape(s)
		if err != nil {
			return "", err // decodeURIComponent throws: a 500 in Node too
		}
		out[i] = d
	}
	return strings.Join(out, "/"), nil
}

// page: GET /pages/{path} (live), ?revision= (uuid or number), /pages/{path}/history or ?history=1.
// A real page named "history" wins.
func (a *api) page(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	ctx, ws, q := r.Context(), auth.Workspace, r.URL.Query()
	segs := strings.Split(r.PathValue("path"), "/")
	pagePath, err := decodeSegs(segs)
	if err != nil {
		return err
	}
	wantHistory := q.Get("history") == "1"
	live, err := GetLivePage(ctx, a.pool, ws.ID, pagePath)
	if err != nil {
		return err
	}
	if !wantHistory && live == nil && len(segs) >= 2 && segs[len(segs)-1] == "history" {
		wantHistory = true
		if pagePath, err = decodeSegs(segs[:len(segs)-1]); err != nil {
			return err
		}
		if live, err = GetLivePage(ctx, a.pool, ws.ID, pagePath); err != nil {
			return err
		}
	}
	// Outside a group-restricted token's scope: same answer as a missing page.
	if live == nil || !auth.CanSeePath(live.Page.Path) {
		return httpx.E(404, "not_found", "Page '"+pagePath+"' not found")
	}
	page := live.Page

	if wantHistory {
		type histRow struct {
			RevisionID string    `db:"id" json:"revision_id"`
			Number     int       `db:"number" json:"number"`
			Path       string    `db:"path" json:"path"`
			Title      string    `db:"title" json:"title"`
			Deleted    bool      `db:"deleted" json:"deleted"`
			CreatedAt  time.Time `db:"created_at" json:"-"`
			Created    string    `db:"-" json:"created_at"`
			Changeset  int       `db:"changeset" json:"changeset"`
			Message    string    `db:"message" json:"message"`
		}
		rows, err := store.All[histRow](ctx, a.pool, `SELECT r.id, r.number, r.path, r.title, r.deleted, r.created_at, c.number AS changeset, c.message
			FROM revisions r JOIN changesets c ON c.id = r.changeset_id WHERE r.page_id = $1 ORDER BY r.number DESC`, page.ID)
		if err != nil {
			return err
		}
		for i := range rows {
			rows[i].Created = httpx.ISO(rows[i].CreatedAt)
		}
		httpx.JSON(w, 200, map[string]any{"path": page.Path, "revisions": rows})
		return nil
	}

	rev := live.Revision
	if wanted := q.Get("revision"); wanted != "" {
		var cond string
		var arg any
		switch {
		case digitsRe.MatchString(wanted):
			n, err := strconv.ParseInt(wanted, 10, 64)
			if err != nil || n > math.MaxInt32 {
				return httpx.E(404, "not_found", "Revision not found")
			}
			cond, arg = "number = $2", n
		case revIDRe.MatchString(wanted):
			if _, err := parseUUID(wanted); err != nil {
				return err
			}
			cond, arg = "id = $2", wanted
		default:
			return httpx.E(400, "invalid", "revision must be a revision id or number")
		}
		rr, err := store.One[Revision](ctx, a.pool, `SELECT * FROM revisions WHERE page_id = $1 AND `+cond+` LIMIT 1`, page.ID, arg)
		if err != nil {
			return err
		}
		if rr == nil {
			return httpx.E(404, "not_found", "Revision not found")
		}
		rev = *rr
	}
	httpx.JSON(w, 200, struct {
		Path       string `json:"path"`
		Title      string `json:"title"`
		RevisionID string `json:"revision_id"`
		Number     int    `json:"number"`
		IsHead     bool   `json:"is_head"`
		Content    string `json:"content"`
		CreatedAt  string `json:"created_at"`
		UpdatedAt  string `json:"updated_at"`
	}{page.Path, rev.Title, rev.ID, rev.Number, page.HeadRevisionID != nil && rev.ID == *page.HeadRevisionID, rev.Content, httpx.ISO(page.CreatedAt), httpx.ISO(rev.CreatedAt)})
	return nil
}

// parseUUID mirrors Postgres accepting the string as a uuid (a malformed one is a 500 in Node).
func parseUUID(s string) (string, error) {
	if !access.IsUUID(s) || strings.Count(s, "-") != 4 || s[8] != '-' || s[13] != '-' || s[18] != '-' || s[23] != '-' {
		return "", errors.New("invalid input syntax for type uuid: " + s)
	}
	return s, nil
}

func (a *api) search(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	q := jsSlice(r.URL.Query().Get("q"), 200)
	limit := clampInt(r.URL.Query().Get("limit"), 20, 1, 50)
	// Group-restricted tokens: over-fetch, then drop hits outside the token's groups.
	fetch := limit
	if auth.HasGroupScope() {
		fetch = min(limit*5, 250)
	}
	hits, err := SearchPages(r.Context(), a.pool, auth.Workspace.ID, q, fetch)
	if err != nil {
		return err
	}
	out := []SearchHit{}
	for _, h := range hits {
		if auth.CanSeePath(h.Path) && len(out) < limit {
			out = append(out, h)
		}
	}
	httpx.JSON(w, 200, map[string]any{"query": q, "results": out})
	return nil
}

// ---- changesets ----

type ChangesetView struct {
	ID           string  `json:"id"`
	Number       int     `json:"number"`
	Status       string  `json:"status"`
	Message      string  `json:"message"`
	AuthorType   string  `json:"author_type"`
	Author       *string `json:"author"`
	CreatedAt    string  `json:"created_at"`
	DecidedAt    *string `json:"decided_at"`
	DecisionNote *string `json:"decision_note"`
}

// ChangesetJSON is the API shape of a changeset with its author label.
func ChangesetJSON(cs *Changeset, author *string) ChangesetView {
	return ChangesetView{cs.ID, cs.Number, cs.Status, cs.Message, cs.AuthorType, author, httpx.ISO(cs.CreatedAt), httpx.ISOp(cs.DecidedAt), cs.DecisionNote}
}

// AuthorLabels maps changeset id to "token:<name>" or the user's email (nil when gone).
func AuthorLabels(ctx context.Context, db store.DB, list []Changeset) (map[string]*string, error) {
	out := map[string]*string{}
	for _, c := range list {
		var label *string
		var err error
		switch {
		case c.AuthorType == "token" && c.AuthorTokenID != nil:
			err = db.QueryRow(ctx, `SELECT 'token:' || name FROM api_tokens WHERE id = $1`, *c.AuthorTokenID).Scan(&label)
		case c.AuthorType != "token" && c.AuthorUserID != nil:
			err = db.QueryRow(ctx, `SELECT email FROM users WHERE id = $1`, *c.AuthorUserID).Scan(&label)
		}
		if err != nil && !noRows(err) {
			return nil, err
		}
		out[c.ID] = label
	}
	return out, nil
}

// VisibleChangesets drops changesets a group-restricted token may not see (every touched group must be in scope).
func VisibleChangesets(ctx context.Context, db store.DB, auth *access.APIAuth, list []Changeset) ([]Changeset, error) {
	if !auth.HasGroupScope() || len(list) == 0 {
		return list, nil
	}
	ids := make([]string, len(list))
	for i, c := range list {
		ids[i] = c.ID
	}
	ops, err := store.All[ChangesetOp](ctx, db, `SELECT * FROM changeset_ops WHERE changeset_id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	hidden := map[string]bool{}
	see := func(id string, g *string) {
		if !auth.TokenAllowsGroup(g) {
			hidden[id] = true
		}
	}
	for _, op := range ops {
		if op.GroupSlug != nil && *op.GroupSlug != "" {
			see(op.ChangesetID, op.GroupSlug)
			renamed := metaStr(op.Meta, "newSlug")
			if _, ok := op.Meta["newSlug"]; !ok || op.Meta["newSlug"] == nil {
				renamed = metaStr(op.Meta, "new_group")
			}
			if renamed != nil && *renamed != "" {
				see(op.ChangesetID, renamed)
			}
		}
		if op.Path != nil && *op.Path != "" {
			see(op.ChangesetID, access.PathGroup(*op.Path))
		}
		if op.NewPath != nil && *op.NewPath != "" {
			see(op.ChangesetID, access.PathGroup(*op.NewPath))
		}
	}
	out := []Changeset{}
	for _, c := range list {
		if !hidden[c.ID] {
			out = append(out, c)
		}
	}
	return out, nil
}

func (a *api) listChangesets(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	if err := auth.RequireIdentified(); err != nil {
		return err
	}
	ctx, q := r.Context(), r.URL.Query()
	status := q.Get("status")
	if status != "" && !contains(ChangesetStatuses, status) {
		return httpx.E(400, "invalid", "status must be one of "+strings.Join(ChangesetStatuses, ", "))
	}
	limit := clampInt(q.Get("limit"), 50, 1, 200)
	sql := `SELECT * FROM changesets WHERE workspace_id = $1`
	args := []any{auth.Workspace.ID}
	if status != "" {
		args = append(args, status)
		sql += ` AND status = $2`
	}
	if before := jsNumber(q.Get("before")); before != 0 && !math.IsNaN(before) {
		args = append(args, before)
		sql += ` AND number < $` + strconv.Itoa(len(args))
	}
	page, err := store.All[Changeset](ctx, a.pool, sql+` ORDER BY number DESC LIMIT `+strconv.Itoa(limit), args...)
	if err != nil {
		return err
	}
	// Cursor follows the unfiltered page, so group-restricted tokens may get short pages.
	list, err := VisibleChangesets(ctx, a.pool, auth, page)
	if err != nil {
		return err
	}
	labels, err := AuthorLabels(ctx, a.pool, list)
	if err != nil {
		return err
	}
	type item struct {
		ChangesetView
		Ops int `json:"ops"`
	}
	items := []item{}
	for _, c := range list {
		var n int
		if err := a.pool.QueryRow(ctx, `SELECT count(*)::int FROM changeset_ops WHERE changeset_id = $1`, c.ID).Scan(&n); err != nil {
			return err
		}
		items = append(items, item{ChangesetJSON(&c, labels[c.ID]), n})
	}
	var next *int
	if len(page) == limit {
		next = &page[len(page)-1].Number
	}
	httpx.JSON(w, 200, map[string]any{"changesets": items, "next_before": next})
	return nil
}

func (a *api) postChangeset(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "write")
	if err != nil {
		return err
	}
	if err := auth.RequireIdentified(); err != nil {
		return err
	}
	if err := auth.AssertSameOrigin(r); err != nil {
		return err
	}
	if !strings.Contains(r.Header.Get("Content-Type"), "application/json") {
		return httpx.E(415, "unsupported_media_type", "Content-Type must be application/json")
	}
	b, err := io.ReadAll(r.Body)
	if err != nil {
		return httpx.E(400, "invalid", "Body is not valid JSON")
	}
	var body any
	if err := json.Unmarshal(b, &body); err != nil {
		return httpx.E(400, "invalid", "Body is not valid JSON")
	}
	raw := map[string]any{}
	if m, ok := body.(map[string]any); ok {
		for _, k := range []string{"message", "ops"} {
			if v, ok := m[k]; ok {
				raw[k] = v
			}
		}
	}
	if vals := r.Header.Values("Idempotency-Key"); len(vals) > 0 {
		raw["idempotencyKey"] = strings.Join(vals, ", ")
	}
	ctx, ws := r.Context(), auth.Workspace
	res, err := submitRaw(ctx, a.pool, ws, auth.Actor, raw, httpx.MetaFrom(r), auth)
	if err != nil {
		return err
	}
	labels, err := AuthorLabels(ctx, a.pool, []Changeset{res.Changeset})
	if err != nil {
		return err
	}
	owner, err := OwnerUsername(ctx, a.pool, ws.ID, ws.CreatedBy)
	if err != nil {
		return err
	}
	cs := res.Changeset
	status := cs.Status
	var reviewURL *string
	switch cs.Status {
	case "applied":
		status = "published"
	case "pending":
		status = "pending_review"
		reviewURL = ptr(WorkspacePath(owner, ws.Slug) + "/review/" + strconv.Itoa(cs.Number))
	}
	code := 201
	if res.Replayed {
		code = 200
	}
	httpx.JSON(w, code, struct {
		Changeset ChangesetView     `json:"changeset"`
		Status    string            `json:"status"`
		Revisions []AppliedRevision `json:"revisions"`
		Replayed  bool              `json:"replayed"`
		ReviewURL *string           `json:"review_url"`
	}{ChangesetJSON(&cs, labels[cs.ID]), status, res.Revisions, res.Replayed, reviewURL})
	return nil
}

func (a *api) changeset(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	if err := auth.RequireIdentified(); err != nil {
		return err
	}
	ctx, number := r.Context(), r.PathValue("number")
	notFound := httpx.E(404, "not_found", "Changeset not found")
	n, err := strconv.ParseInt(number, 10, 64)
	if !digitsRe.MatchString(number) || err != nil {
		return notFound
	}
	cs, err := store.One[Changeset](ctx, a.pool, `SELECT * FROM changesets WHERE workspace_id = $1 AND number = $2 LIMIT 1`, auth.Workspace.ID, n)
	if err != nil {
		return err
	}
	if cs == nil {
		return notFound
	}
	if vis, err := VisibleChangesets(ctx, a.pool, auth, []Changeset{*cs}); err != nil {
		return err
	} else if len(vis) == 0 {
		return notFound
	}
	labels, err := AuthorLabels(ctx, a.pool, []Changeset{*cs})
	if err != nil {
		return err
	}
	files, err := PreviewChangeset(ctx, a.pool, cs.ID)
	if err != nil {
		return err
	}
	httpx.JSON(w, 200, map[string]any{"changeset": ChangesetJSON(cs, labels[cs.ID]), "files": files})
	return nil
}

// ---- attachments ----

func (a *api) upload(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "write")
	if err != nil {
		return err
	}
	if err := auth.RequireIdentified(); err != nil {
		return err
	}
	if err := auth.AssertSameOrigin(r); err != nil {
		return err
	}
	if auth.Kind == "user" && !access.RoleAtLeast(auth.Role, "admin") {
		return httpx.E(403, "forbidden", "Only workspace admins can upload directly; agents upload with an API token")
	}
	max := files.MaxUploadBytes()
	if r.ContentLength > 0 && float64(r.ContentLength) > max+64*1024 {
		return files.TooLarge(max)
	}
	r.Body = http.MaxBytesReader(w, r.Body, int64(max)+64*1024)
	err = r.ParseMultipartForm(32 << 20)
	var tooBig *http.MaxBytesError
	switch {
	case errors.As(err, &tooBig):
		return files.TooLarge(max)
	case errors.Is(err, http.ErrNotMultipart) && strings.HasPrefix(r.Header.Get("Content-Type"), "application/x-www-form-urlencoded"):
		return httpx.E(400, "invalid", "Missing 'file' field")
	case err != nil:
		return httpx.E(400, "invalid", "Expected multipart/form-data with a 'file' field")
	}
	defer r.MultipartForm.RemoveAll()
	fhs := r.MultipartForm.File["file"]
	if len(fhs) == 0 {
		return httpx.E(400, "invalid", "Missing 'file' field")
	}
	b, err := readPart(fhs[0])
	if err != nil {
		return err
	}
	att, dedup, err := files.SaveAttachment(r.Context(), a.pool, auth.Workspace, auth.Actor, fhs[0].Filename, b, httpx.MetaFrom(r))
	if err != nil {
		return err
	}
	code := 201
	if dedup {
		code = 200
	}
	httpx.JSON(w, code, struct {
		ID           string `json:"id"`
		Filename     string `json:"filename"`
		Mime         string `json:"mime"`
		Size         int64  `json:"size"`
		SHA256       string `json:"sha256"`
		Deduplicated bool   `json:"deduplicated"`
		URL          string `json:"url"`
		Markdown     string `json:"markdown"`
	}{att.ID, att.Filename, att.Mime, att.Size, att.SHA256, dedup, files.URL(auth.Workspace.Slug, att.ID), files.Markdown(att)})
	return nil
}

func readPart(fh *multipart.FileHeader) ([]byte, error) {
	f, err := fh.Open()
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var buf bytes.Buffer
	_, err = buf.ReadFrom(f)
	return buf.Bytes(), err
}

// loadAttachment: an attachment of this workspace the caller may see; unlinked uploads are hidden from anonymous readers.
func (a *api) loadAttachment(ctx context.Context, auth *access.APIAuth, id string) (*files.Attachment, error) {
	notFound := httpx.E(404, "not_found", "Attachment not found")
	if !revIDRe.MatchString(id) {
		return nil, notFound
	}
	if _, err := parseUUID(id); err != nil {
		return nil, err
	}
	att, err := store.One[files.Attachment](ctx, a.pool, `SELECT * FROM attachments WHERE id = $1 AND workspace_id = $2 LIMIT 1`, id, auth.Workspace.ID)
	if err != nil {
		return nil, err
	}
	if att == nil || (auth.Kind == "anonymous" && att.FirstLinkedAt == nil) {
		return nil, notFound
	}
	return att, nil
}

func (a *api) attachment(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	att, err := a.loadAttachment(r.Context(), auth, r.PathValue("id"))
	if err != nil {
		return err
	}
	httpx.JSON(w, 200, struct {
		ID        string `json:"id"`
		Filename  string `json:"filename"`
		Mime      string `json:"mime"`
		Size      int64  `json:"size"`
		SHA256    string `json:"sha256"`
		Linked    bool   `json:"linked"`
		CreatedAt string `json:"created_at"`
		URL       string `json:"url"`
		Markdown  string `json:"markdown"`
	}{att.ID, att.Filename, att.Mime, att.Size, att.SHA256, att.FirstLinkedAt != nil, httpx.ISO(att.CreatedAt), files.URL(auth.Workspace.Slug, att.ID), files.Markdown(att)})
	return nil
}

func contentDisposition(inline bool, filename string) string {
	var fb strings.Builder
	for _, u := range utf16.Encode([]rune(filename)) {
		if u < 0x20 || u > 0x7e || u == '"' || u == '\\' {
			fb.WriteByte('_')
		} else {
			fb.WriteByte(byte(u))
		}
	}
	kind := "attachment"
	if inline {
		kind = "inline"
	}
	return kind + `; filename="` + fb.String() + `"; filename*=UTF-8''` + encodeURIComponent(filename)
}

func (a *api) attachmentRaw(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	att, err := a.loadAttachment(r.Context(), auth, r.PathValue("id"))
	if err != nil {
		return err
	}
	b, err := files.ReadBlob(att.BlobKey)
	if err != nil {
		return httpx.E(404, "not_found", "Attachment file is missing")
	}
	inline := files.IsImageMime(att.Mime)
	etag := `"` + att.SHA256 + `"`
	ct := att.Mime
	if strings.HasPrefix(ct, "text/") {
		ct += "; charset=utf-8"
	}
	cache := "private, max-age=0, must-revalidate"
	if auth.Workspace.Visibility == "public" && att.FirstLinkedAt != nil {
		cache = "public, max-age=3600"
	}
	hd := w.Header()
	hd.Set("Content-Type", ct)
	hd.Set("Content-Length", strconv.Itoa(len(b)))
	hd.Set("Content-Disposition", contentDisposition(inline, att.Filename))
	hd.Set("X-Content-Type-Options", "nosniff")
	hd.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	hd.Set("Cross-Origin-Resource-Policy", "same-origin")
	hd.Set("ETag", etag)
	hd.Set("Cache-Control", cache)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(304)
		return nil
	}
	w.WriteHeader(200)
	_, _ = w.Write(b)
	return nil
}

// ---- audit ----

// audit: GET /audit. Token with read scope or member >= reviewer. Paged JSON, or format=json|csv export.
func (a *api) audit(w http.ResponseWriter, r *http.Request) error {
	auth, err := a.auth(r, "read")
	if err != nil {
		return err
	}
	if auth.Kind == "anonymous" {
		return httpx.E(401, "unauthorized", "Authentication required")
	}
	if auth.Kind == "user" && !access.RoleAtLeast(auth.Role, "reviewer") {
		return httpx.E(403, "forbidden", "Reviewer role required")
	}
	// The audit log spans every group; a group-limited token must not read it.
	if auth.HasGroupScope() {
		return httpx.E(403, "forbidden", "Group-limited tokens cannot read the audit log")
	}
	ctx, ws, q := r.Context(), auth.Workspace, r.URL.Query()
	f := ParseAuditFilters(q)
	format := q.Get("format")

	if format == "csv" || format == "json" {
		ct := "application/json; charset=utf-8"
		if format == "csv" {
			ct = "text/csv; charset=utf-8"
		}
		hd := w.Header()
		hd.Set("Content-Type", ct)
		hd.Set("Content-Disposition", `attachment; filename="atlas-audit-`+ws.Slug+"-"+time.Now().UTC().Format("2006-01-02")+"."+format+`"`)
		hd.Set("Cache-Control", "no-store")
		hd.Set("X-Content-Type-Options", "nosniff")
		if format == "csv" {
			_, _ = io.WriteString(w, strings.Join(CSVHeader, ",")+"\r\n")
		} else {
			_, _ = io.WriteString(w, "[")
		}
		first := true
		err := IterateAudit(ctx, a.pool, ws.ID, f, 1000, nil, func(rows []AuditRow) (bool, error) {
			var b strings.Builder
			for _, row := range rows {
				if format == "csv" {
					b.WriteString(CSVRow(row) + "\r\n")
					continue
				}
				if !first {
					b.WriteByte(',')
				}
				first = false
				var j bytes.Buffer
				enc := json.NewEncoder(&j)
				enc.SetEscapeHTML(false) // JSON.stringify does not escape <, > and &
				if err := enc.Encode(JSONRow(row)); err != nil {
					return false, err
				}
				b.Write(bytes.TrimSuffix(j.Bytes(), []byte("\n")))
			}
			_, err := io.WriteString(w, b.String())
			return true, err
		})
		if err != nil {
			// Headers are sent; like the Node stream, the body is cut short.
			panic(http.ErrAbortHandler)
		}
		if format == "json" {
			_, _ = io.WriteString(w, "]")
		}
		return nil
	}
	if format != "" {
		return httpx.E(400, "invalid", "format must be json or csv")
	}
	limit := clampInt(q.Get("limit"), 100, 1, 1000)
	var before *int64
	if raw := q.Get("before"); raw != "" {
		n := jsNumber(raw)
		if math.IsNaN(n) || math.IsInf(n, 0) || n != math.Trunc(n) {
			return httpx.E(400, "invalid", "before must be an integer id")
		}
		before = ptr(int64(n))
	}
	events := []AuditJSON{}
	var next *int64
	err = IterateAudit(ctx, a.pool, ws.ID, f, limit, before, func(rows []AuditRow) (bool, error) {
		for _, row := range rows {
			events = append(events, JSONRow(row))
		}
		if len(rows) == limit {
			next = &rows[len(rows)-1].ID
		}
		return false, nil
	})
	if err != nil {
		return err
	}
	httpx.JSON(w, 200, map[string]any{"events": events, "next_before": next})
	return nil
}
