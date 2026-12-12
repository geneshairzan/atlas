package wiki

import (
	"context"
	"errors"
	"testing"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/aetosky/atlas/be/internal/testdb"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ctx = context.Background()

type fixture struct {
	t        *testing.T
	pool     *pgxpool.Pool
	ws       *store.Workspace
	owner    *store.User
	reviewer *store.User
	token    *store.APIToken
	tokenRaw string
	tokActor audit.Actor
	ownActor audit.Actor
}

func setup(t *testing.T, requireReview bool) *fixture {
	t.Helper()
	p := testdb.Open(t)
	f := &fixture{t: t, pool: p}
	ownerID := testdb.User(t, p, "o-"+testdb.Uniq()+"@example.test")
	wsID := testdb.Workspace(t, p, "wt-"+testdb.Uniq(), "private", requireReview, ownerID)
	f.ws = f.refresh(wsID)
	f.owner = f.user(ownerID)
	f.reviewer = f.mkUser("reviewer")
	f.token, f.tokenRaw = f.mkToken(nil, nil, []string{"read", "write"})
	f.tokActor = access.TokenActor(f.token)
	f.ownActor = access.UserActor(f.owner)
	return f
}

func (f *fixture) refresh(id string) *store.Workspace {
	w, err := store.One[store.Workspace](ctx, f.pool, `SELECT * FROM workspaces WHERE id = $1`, id)
	if err != nil || w == nil {
		f.t.Fatal(err)
	}
	return w
}

func (f *fixture) user(id string) *store.User {
	u, err := store.One[store.User](ctx, f.pool, `SELECT * FROM users WHERE id = $1`, id)
	if err != nil || u == nil {
		f.t.Fatal(err)
	}
	return u
}

func (f *fixture) mkUser(role string) *store.User {
	id := testdb.User(f.t, f.pool, "u-"+testdb.Uniq()+"@example.test")
	if role != "" {
		testdb.Member(f.t, f.pool, f.ws.ID, id, role)
	}
	return f.user(id)
}

// mkToken creates a workspace key; createdBy nil = owner.
func (f *fixture) mkToken(createdBy *string, groupScope []string, scopes []string) (*store.APIToken, string) {
	raw := "at_" + testdb.Uniq() + testdb.Uniq()
	by := f.ws.CreatedBy
	if createdBy != nil {
		by = createdBy
	}
	t, err := store.One[store.APIToken](ctx, f.pool, `INSERT INTO api_tokens (workspace_id, name, token_hash, prefix, scopes, group_scope, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`, f.ws.ID, "agent-"+testdb.Uniq(), access.SHA256(raw), raw[:8], scopes, groupScope, *by)
	if err != nil {
		f.t.Fatal(err)
	}
	return t, raw
}

func (f *fixture) setReview(on, allowSelf bool) {
	if _, err := f.pool.Exec(ctx, `UPDATE workspaces SET require_review = $1, allow_self_approval = $2 WHERE id = $3`, on, allowSelf, f.ws.ID); err != nil {
		f.t.Fatal(err)
	}
	f.ws = f.refresh(f.ws.ID)
}

func (f *fixture) submit(actor audit.Actor, msg string, ops ...OpInput) (*SubmitResult, error) {
	return SubmitChangeset(ctx, f.pool, f.ws, actor, SubmitInput{Message: msg, Ops: ops}, httpx.Meta{}, nil)
}

func (f *fixture) mustSubmit(actor audit.Actor, msg string, ops ...OpInput) *SubmitResult {
	f.t.Helper()
	r, err := f.submit(actor, msg, ops...)
	if err != nil {
		f.t.Fatal(err)
	}
	return r
}

func (f *fixture) live(path string) *Page {
	p, err := findLivePage(ctx, f.pool, f.ws.ID, path)
	if err != nil {
		f.t.Fatal(err)
	}
	return p
}

func upsert(path, content string, base *string) OpInput {
	return OpInput{Op: "upsert", Path: path, Content: content, BaseRevision: base}
}

func groupCreate(slug, name string) OpInput {
	return OpInput{Op: "group.create", Group: slug, Name: &name}
}

// apiErr asserts err is an *httpx.Error with status (and code when not "").
func apiErr(t *testing.T, err error, status int, code string) *httpx.Error {
	t.Helper()
	var e *httpx.Error
	if !errors.As(err, &e) || e.Status != status || (code != "" && e.Code != code) {
		t.Fatalf("want %d %s, got %v", status, code, err)
	}
	return e
}
