package contract

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// ---------------------------------------------------------------------------
// HTTP client
// ---------------------------------------------------------------------------

type client struct{ base string }

func newClient(t *testing.T) *client {
	u := os.Getenv("ATLAS_URL")
	if u == "" {
		t.Skip("ATLAS_URL not set; run app/backend/contract/run.sh")
	}
	return &client{base: u}
}

type response struct {
	code   int
	header http.Header
	body   []byte
}

// hdr is a request header set. Helpers below build the common ones.
type hdr map[string]string

func bearer(tok string) hdr { return hdr{"Authorization": "Bearer " + tok} }
func cookie(raw string) hdr { return hdr{"Cookie": "atlas_session=" + raw} }
func (h hdr) with(k, v string) hdr {
	out := hdr{}
	for a, b := range h {
		out[a] = b
	}
	out[k] = v
	return out
}

// do sends JSON (when body != nil) and never follows redirects.
func (c *client) do(t *testing.T, method, path string, body any, headers map[string]string) *response {
	t.Helper()
	var rd io.Reader
	ct := ""
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
		ct = "application/json"
	}
	return c.raw(t, method, path, rd, ct, headers)
}

// raw sends an arbitrary body with the given Content-Type ("" = none).
func (c *client) raw(t *testing.T, method, path string, body io.Reader, contentType string, headers map[string]string) *response {
	t.Helper()
	req, err := http.NewRequest(method, c.base+path, body)
	if err != nil {
		t.Fatal(err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	cl := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := cl.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return &response{res.StatusCode, res.Header, b}
}

// upload posts multipart/form-data with one file under `field`.
func (c *client) upload(t *testing.T, path, field, filename string, data []byte, headers map[string]string) *response {
	t.Helper()
	var buf bytes.Buffer
	w := multipart.NewWriter(&buf)
	if field != "" {
		fw, _ := w.CreateFormFile(field, filename)
		fw.Write(data)
	} else {
		w.WriteField("note", "no file")
	}
	w.Close()
	return c.raw(t, "POST", path, &buf, w.FormDataContentType(), headers)
}

func (r *response) status(t *testing.T, want int) {
	t.Helper()
	if r.code != want {
		t.Fatalf("status %d, want %d: %s", r.code, want, r.body)
	}
}

func (r *response) json(t *testing.T) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(r.body, &m); err != nil {
		t.Fatalf("not a JSON object: %s", r.body)
	}
	return m
}

// ok asserts a successful API JSON response: status, JSON content type, Cache-Control: no-store.
func (r *response) ok(t *testing.T, want int) map[string]any {
	t.Helper()
	r.status(t, want)
	r.isJSON(t)
	if got := r.header.Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control %q, want no-store", got)
	}
	return r.json(t)
}

func (r *response) isJSON(t *testing.T) {
	t.Helper()
	if ct := r.header.Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Fatalf("Content-Type %q, want application/json", ct)
	}
}

// apiErr asserts the error envelope {error:{code,message,details?}}. message "" = not checked.
// Returns the error object for details checks.
func (r *response) apiErr(t *testing.T, status int, code, message string) map[string]any {
	t.Helper()
	r.status(t, status)
	r.isJSON(t)
	m := r.json(t)
	e, ok := m["error"].(map[string]any)
	if !ok {
		t.Fatalf("no error object: %s", r.body)
	}
	if e["code"] != code {
		t.Fatalf("error.code %v, want %q: %s", e["code"], code, r.body)
	}
	if _, ok := e["message"].(string); !ok {
		t.Fatalf("error.message missing: %s", r.body)
	}
	if message != "" && e["message"] != message {
		t.Fatalf("error.message %q, want %q", e["message"], message)
	}
	return e
}

// noDetails asserts that error.details is absent (Node drops undefined keys).
func noDetails(t *testing.T, e map[string]any) {
	t.Helper()
	if _, has := e["details"]; has {
		t.Fatalf("error.details present, want absent: %v", e["details"])
	}
}

// ---------------------------------------------------------------------------
// Value assertions
// ---------------------------------------------------------------------------

var (
	reISO  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`)
	reUUID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	reHex  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

func isISO(t *testing.T, v any, what string) {
	t.Helper()
	s, _ := v.(string)
	if !reISO.MatchString(s) {
		t.Fatalf("%s = %v, want ISO millisecond UTC timestamp", what, v)
	}
}

func isUUID(t *testing.T, v any, what string) string {
	t.Helper()
	s, _ := v.(string)
	if !reUUID.MatchString(s) {
		t.Fatalf("%s = %v, want uuid", what, v)
	}
	return s
}

// eq compares JSON-decoded values (numbers are float64).
func eq(t *testing.T, got, want any, what string) {
	t.Helper()
	g, _ := json.Marshal(got)
	w, _ := json.Marshal(want)
	if !bytes.Equal(g, w) {
		t.Fatalf("%s = %s, want %s", what, g, w)
	}
}

// keys asserts the object has exactly these keys.
func keys(t *testing.T, m map[string]any, want ...string) {
	t.Helper()
	have := map[string]bool{}
	for k := range m {
		have[k] = true
	}
	for _, k := range want {
		if !have[k] {
			t.Fatalf("missing key %q in %v", k, m)
		}
		delete(have, k)
	}
	if len(have) > 0 {
		t.Fatalf("unexpected keys %v in %v", have, m)
	}
}

func obj(t *testing.T, v any, what string) map[string]any {
	t.Helper()
	m, ok := v.(map[string]any)
	if !ok {
		t.Fatalf("%s is %T, want object", what, v)
	}
	return m
}

func arr(t *testing.T, v any, what string) []any {
	t.Helper()
	a, ok := v.([]any)
	if !ok {
		t.Fatalf("%s is %T, want array", what, v)
	}
	return a
}

// ---------------------------------------------------------------------------
// Database seeding (rows the API cannot create: users, workspaces, members, keys, sessions)
// ---------------------------------------------------------------------------

var (
	poolOnce sync.Once
	pool     *pgxpool.Pool
	seq      atomic.Int64
)

func db(t *testing.T) *pgxpool.Pool {
	t.Helper()
	poolOnce.Do(func() {
		dsn := os.Getenv("DATABASE_URL")
		if dsn == "" {
			return
		}
		p, err := pgxpool.New(context.Background(), dsn)
		if err != nil {
			panic(err)
		}
		pool = p
	})
	if pool == nil {
		t.Skip("DATABASE_URL not set; run app/backend/contract/run.sh")
	}
	return pool
}

func exec(t *testing.T, q string, args ...any) {
	t.Helper()
	if _, err := db(t).Exec(context.Background(), q, args...); err != nil {
		t.Fatalf("seed %q: %v", q, err)
	}
}

func scalar[T any](t *testing.T, q string, args ...any) T {
	t.Helper()
	var v T
	if err := db(t).QueryRow(context.Background(), q, args...).Scan(&v); err != nil {
		t.Fatalf("query %q: %v", q, err)
	}
	return v
}

func randHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func sha256Hex(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

// uniq returns a lowercase slug-safe unique name.
func uniq(prefix string) string {
	return fmt.Sprintf("%s-%d-%s", prefix, seq.Add(1), randHex(3))
}

type user struct{ id, email, username string }

func seedUser(t *testing.T) user {
	t.Helper()
	name := uniq("u")
	u := user{email: name + "@example.test", username: name}
	u.id = scalar[string](t, `insert into users (sentra_id, email, name, username) values ($1, $2, $3, $4) returning id::text`, "sentra-"+name, u.email, "User "+name, name)
	return u
}

type workspace struct {
	id, slug, name string
	owner          user
}

type wsOpt struct {
	public bool
	review bool
}

// seedWorkspace creates a workspace whose creator (owner member) has a username.
func seedWorkspace(t *testing.T, o wsOpt) workspace {
	t.Helper()
	owner := seedUser(t)
	slug := uniq("ws")
	vis := "private"
	if o.public {
		vis = "public"
	}
	w := workspace{slug: slug, name: "WS " + slug, owner: owner}
	w.id = scalar[string](t, `insert into workspaces (name, slug, visibility, require_review, created_by) values ($1, $2, $3, $4, $5) returning id::text`, w.name, slug, vis, o.review, owner.id)
	addMember(t, w, owner, "owner")
	return w
}

func addMember(t *testing.T, w workspace, u user, role string) {
	t.Helper()
	exec(t, `insert into members (workspace_id, user_id, role) values ($1, $2, $3)`, w.id, u.id, role)
}

type token struct{ id, raw, name string }

type tokOpt struct {
	workspace string   // workspace id
	user      string   // user id (user-level key)
	project   string   // review project id
	scopes    []string // default read, write
	groups    []string // nil = all groups
	createdBy string   // default: user, else a fresh user
	revoked   bool
}

func seedToken(t *testing.T, o tokOpt) token {
	t.Helper()
	if o.scopes == nil {
		o.scopes = []string{"read", "write"}
	}
	if o.createdBy == "" {
		o.createdBy = o.user
	}
	if o.createdBy == "" {
		o.createdBy = seedUser(t).id
	}
	tk := token{raw: "at_" + randHex(16), name: uniq("tok")}
	nul := func(s string) any {
		if s == "" {
			return nil
		}
		return s
	}
	tk.id = scalar[string](t, `insert into api_tokens (workspace_id, user_id, review_project_id, name, token_hash, prefix, scopes, group_scope, created_by, revoked_at)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, case when $10 then now() else null end) returning id::text`,
		nul(o.workspace), nul(o.user), nul(o.project), tk.name, sha256Hex(tk.raw), tk.raw[:11], o.scopes, o.groups, o.createdBy, o.revoked)
	return tk
}

// seedSession returns the raw atlas_session cookie value.
func seedSession(t *testing.T, u user, expired bool) string {
	t.Helper()
	raw := randHex(32)
	exp := "now() + interval '1 hour'"
	if expired {
		exp = "now() - interval '1 minute'"
	}
	exec(t, `insert into sessions (id, user_id, expires_at) values ($1, $2, `+exp+`)`, sha256Hex(raw), u.id)
	return raw
}

type project struct{ id, slug, name string }

func seedProject(t *testing.T) project {
	t.Helper()
	slug := uniq("rp")
	p := project{slug: slug, name: "Project " + slug}
	p.id = scalar[string](t, `insert into review_projects (slug, name) values ($1, $2) returning id::text`, slug, p.name)
	return p
}

func addReviewMember(t *testing.T, p project, u user, role string) {
	t.Helper()
	exec(t, `insert into review_members (project_id, user_id, role) values ($1, $2, $3)`, p.id, u.id, role)
}

// ---------------------------------------------------------------------------
// API shortcuts
// ---------------------------------------------------------------------------

func wsPath(w workspace, rest string) string { return "/api/v1/w/" + w.slug + rest }

// op builders for changesets
func upsert(path, content string, base any) map[string]any {
	return map[string]any{"op": "upsert", "path": path, "content": content, "base_revision": base}
}

func groupCreate(slug, name string) map[string]any {
	return map[string]any{"op": "group.create", "group": slug, "name": name}
}

// submit posts a changeset and returns the decoded body after asserting the status.
func (c *client) submit(t *testing.T, w workspace, h hdr, want int, msg string, ops ...map[string]any) map[string]any {
	t.Helper()
	res := c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": msg, "ops": ops}, h)
	if want >= 400 {
		res.status(t, want)
		return res.json(t)
	}
	return res.ok(t, want)
}

// revisionID returns the revision id of `path` from a submit response.
func revisionID(t *testing.T, body map[string]any, path string) string {
	t.Helper()
	for _, r := range arr(t, body["revisions"], "revisions") {
		m := obj(t, r, "revision")
		if m["path"] == path {
			return m["revision_id"].(string)
		}
	}
	t.Fatalf("no revision for %q in %v", path, body["revisions"])
	return ""
}

// origin is a same-origin Origin header value for cookie-authenticated writes.
func (c *client) origin() string { return c.base }
