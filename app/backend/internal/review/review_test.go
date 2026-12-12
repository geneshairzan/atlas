package review

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/aetosky/atlas/be/internal/testdb"
	"github.com/jackc/pgx/v5/pgxpool"
)

func TestParseSubmitMatchesZod(t *testing.T) {
	// Expected messages captured from the Node zod schema.
	cases := []struct{ body, want string }{
		{`null`, "Invalid input: expected object, received null"},
		{`[]`, "Invalid input: expected object, received array"},
		{`{}`, "Invalid input: expected string, received undefined; Invalid input: expected string, received undefined"},
		{`{"task_id":"a b","content":" "}`, "task_id must match [A-Za-z0-9._:-]{1,128}; content is required"},
		{`{"task_id":"settings","content":"x"}`, "task_id 'settings' is reserved"},
		{`{"task_id":"a","content":"x","kind":null}`, `Invalid option: expected one of "task"|"rfc"`},
		{`{"task_id":"a","content":"x","rfc_no":1.5}`, "Invalid input: expected int, received number"},
		{`{"task_id":"a","content":"x","rfc_no":0}`, "Too small: expected number to be >0"},
		{`{"task_id":"a","content":"x","rfc_no":"3"}`, "Invalid input: expected number, received string"},
		{`{"task_id":"a","content":"x","rfc_no":-1e300}`, "Too small: expected int to be >=-9007199254740991; Too small: expected number to be >0"},
		{`{"task_id":"a","content":"x","rfc_no":1e300}`, "Too big: expected int to be <=9007199254740991"},
		{`{"task_id":"a","content":"\u0000 "}`, "content must not contain NUL bytes"},
		{`{"task_id":"a","content":"\ufeff"}`, "content is required"},
		{`{"task_id":"a","content":"x","rfc_no":null}`, ""},
	}
	for _, c := range cases {
		var v any
		if err := json.Unmarshal([]byte(c.body), &v); err != nil {
			t.Fatal(err)
		}
		_, err := ParseSubmit(v)
		got := ""
		if err != nil {
			got = err.(*httpx.Error).Message
		}
		if got != c.want {
			t.Errorf("%s: got %q, want %q", c.body, got, c.want)
		}
	}
}

func TestDeriveTitle(t *testing.T) {
	cases := []struct{ content, want string }{
		{"# Plan A\nv1", "Plan A"},
		{"# Title ##  \r\nbody", "Title"},
		{"---\ntitle: Move the backend\nstatus: x\n---\n# H1", "Move the backend"},
		{"---\ntitle: \"Quoted \\\"x\\\"\"\n---\n", `Quoted "x"`},
		{"---\ntitle: 'It''s'\n---\n", "It's"},
		{"---\ntitle: 42\n---\n# Num", "Num"},
		{"```\n# not\n```\n# Real", "Real"},
		{"```\n# unclosed", "unclosed"},
		{"no heading", "T-1"},
	}
	for _, c := range cases {
		if got, _ := deriveTitle(c.content, "T-1"); got != c.want {
			t.Errorf("%q: got %q, want %q", c.content, got, c.want)
		}
	}
}

func TestPositiveIntAndPaths(t *testing.T) {
	for s, want := range map[string]int{"7": 7, "0007": 7, "RFC-0007": 7, "rfc-12": 12, " 3 ": 3, "0x10": 16, "1e1": 10, "7.0": 7} {
		if n, err := positiveInt(s, "bad"); err != nil || n != want {
			t.Errorf("%q: got %d, %v", s, n, err)
		}
	}
	for _, s := range []string{"", "0", "-1", "1.5", "abc", "Infinity", "RFC-", "0o9"} {
		var ae *httpx.Error
		if _, err := positiveInt(s, "bad"); !errors.As(err, &ae) || ae.Status != 400 {
			t.Errorf("%q: want 400, got %v", s, err)
		}
	}
	if _, err := positiveInt("99999999999", "bad"); err == nil || errors.As(err, new(*httpx.Error)) {
		t.Errorf("beyond int4 must be a 500, got %v", err)
	}
	if got := ReviewPath("p", "a:b c"); got != "/review/p/a%3Ab%20c" {
		t.Errorf("ReviewPath = %q", got)
	}
}

type fx struct {
	t    *testing.T
	pool *pgxpool.Pool
	mux  *http.ServeMux
}

func (f *fx) user(email string) *store.User {
	id := testdb.User(f.t, f.pool, email)
	u, err := store.One[store.User](context.Background(), f.pool, `SELECT * FROM users WHERE id = $1`, id)
	if err != nil {
		f.t.Fatal(err)
	}
	return u
}

func (f *fx) userKey(u *store.User) string {
	raw := "at_test_" + testdb.Uniq() + testdb.Uniq()
	if _, err := f.pool.Exec(context.Background(), `INSERT INTO api_tokens (user_id, name, token_hash, prefix, scopes, created_by)
		VALUES ($1,'rv-user',$2,$3,'{read,write}',$1)`, u.ID, access.SHA256(raw), raw[:10]); err != nil {
		f.t.Fatal(err)
	}
	return raw
}

func (f *fx) session(u *store.User) string {
	cookie := "sess-" + testdb.Uniq() + testdb.Uniq()
	if _, err := f.pool.Exec(context.Background(), `INSERT INTO sessions (id, user_id, expires_at) VALUES ($1,$2, now() + interval '1 hour')`, access.SHA256(cookie), u.ID); err != nil {
		f.t.Fatal(err)
	}
	return cookie
}

type resp struct {
	status int
	body   map[string]any
	raw    string
}

// do sends a request; auth is "Bearer x", "Basic x", "cookie:x" or "".
func (f *fx) do(method, path, auth string, body any, hdr ...string) resp {
	var rd *strings.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = strings.NewReader(string(b))
	} else {
		rd = strings.NewReader("")
	}
	r := httptest.NewRequest(method, path, rd)
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("X-Forwarded-For", "10.0.0.7")
	if c, ok := strings.CutPrefix(auth, "cookie:"); ok {
		r.AddCookie(&http.Cookie{Name: access.SessionCookie, Value: c})
	} else if auth != "" {
		r.Header.Set("Authorization", auth)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		r.Header.Set(hdr[i], hdr[i+1])
	}
	w := httptest.NewRecorder()
	f.mux.ServeHTTP(w, r)
	out := resp{status: w.Code, raw: w.Body.String()}
	_ = json.Unmarshal(w.Body.Bytes(), &out.body)
	return out
}

func wantStatus(t *testing.T, r resp, status int) {
	t.Helper()
	if r.status != status {
		t.Fatalf("status %d, want %d: %s", r.status, status, r.raw)
	}
}

func wantErr(t *testing.T, err error, status int, code string) {
	t.Helper()
	var ae *httpx.Error
	if !errors.As(err, &ae) || ae.Status != status || (code != "" && ae.Code != code) {
		t.Fatalf("got %v, want %d %s", err, status, code)
	}
}

func TestReviews(t *testing.T) {
	t.Setenv("RATE_LIMIT_READ_PER_MIN", "0")
	t.Setenv("RATE_LIMIT_WRITE_PER_MIN", "0")
	ctx := context.Background()
	pool := testdb.Open(t)
	f := &fx{t: t, pool: pool, mux: http.NewServeMux()}
	Register(f.mux, pool)
	m := httpx.Meta{}
	tag := testdb.Uniq()

	owner := f.user("rv-owner-" + tag + "@example.test")
	reviewer := f.user("rv-reviewer-" + tag + "@example.test")
	viewer := f.user("rv-viewer-" + tag + "@example.test")
	p, err := CreateProject(ctx, pool, owner, "rv-test-"+tag, "Review test", m)
	if err != nil {
		t.Fatal(err)
	}
	other, err := CreateProject(ctx, pool, owner, "rv-other-"+tag, "Other", m)
	if err != nil {
		t.Fatal(err)
	}
	_, err = CreateProject(ctx, pool, owner, "rv-test-"+tag, "dup", m)
	wantErr(t, err, 409, "conflict")
	_, err = CreateProject(ctx, pool, owner, "review", "", m)
	wantErr(t, err, 400, "invalid")
	if err := AddMember(ctx, pool, p, owner, strings.ToUpper(reviewer.Email), "reviewer", m); err != nil {
		t.Fatal(err)
	}
	if err := AddMember(ctx, pool, p, owner, viewer.Email, "viewer", m); err != nil {
		t.Fatal(err)
	}
	wantErr(t, AddMember(ctx, pool, p, owner, viewer.Email, "viewer", m), 409, "conflict")
	raw, err := CreateProjectToken(ctx, pool, p, owner, "agent", []string{"write"}, m)
	if err != nil {
		t.Fatal(err)
	}
	otherRaw, err := CreateProjectToken(ctx, pool, other, owner, "agent", []string{"read", "write"}, m)
	if err != nil {
		t.Fatal(err)
	}
	wsID := testdb.Workspace(t, pool, "rv-ws-"+tag, "private", false, owner.ID)
	wsRaw := "at_ws_" + tag + testdb.Uniq()
	if _, err := pool.Exec(ctx, `INSERT INTO api_tokens (workspace_id, name, token_hash, prefix, scopes, created_by) VALUES ($1,'rv-ws',$2,$3,'{read,write}',$4)`,
		wsID, access.SHA256(wsRaw), wsRaw[:10], owner.ID); err != nil {
		t.Fatal(err)
	}
	ownerKey, viewerKey := f.userKey(owner), f.userKey(viewer)
	bearer := func(k string) string { return "Bearer " + k }
	items := "/api/v1/review/" + p.Slug + "/items"
	post := func(body any, auth string, project string) resp {
		return f.do("POST", "/api/v1/review/"+project+"/items", auth, body)
	}
	getDoc := func(taskID, auth string) resp { return f.do("GET", items+"/"+taskID, auth, nil) }

	t.Run("submit creates revisions; identical content is a no-op", func(t *testing.T) {
		a := post(map[string]any{"task_id": "T-1", "content": "# Plan A\nv1"}, bearer(raw), p.Slug)
		wantStatus(t, a, 201)
		if _, ok := a.body["content"]; ok {
			t.Fatal("submit response must not include content")
		}
		b := post(map[string]any{"task_id": "T-1", "content": "# Plan A\nv2"}, bearer(raw), p.Slug)
		wantStatus(t, b, 200)
		if b.body["current_revision"] != 2.0 || b.body["revision_created"] != true {
			t.Fatalf("%s", b.raw)
		}
		c := post(map[string]any{"task_id": "T-1", "content": "# Plan A\nv2"}, bearer(raw), p.Slug)
		if c.body["revision_created"] != false || c.body["current_revision"] != 2.0 || c.body["title"] != "Plan A" {
			t.Fatalf("%s", c.raw)
		}
	})

	var rfcAuth float64
	t.Run("RFC numbers come from rfc_seq and resolve by number", func(t *testing.T) {
		r1 := post(map[string]any{"task_id": "rfc-auth", "kind": "rfc", "content": "# Auth"}, bearer(raw), p.Slug)
		r2 := post(map[string]any{"task_id": "rfc-cache", "kind": "rfc", "content": "# Cache"}, bearer(raw), p.Slug)
		rfcAuth = r1.body["rfc_no"].(float64)
		if r2.body["rfc_no"] != rfcAuth+1 || r1.body["rfc"] != fmt.Sprintf("RFC-%04d", int(rfcAuth)) {
			t.Fatalf("%s / %s", r1.raw, r2.raw)
		}
		got := f.do("GET", fmt.Sprintf("/api/v1/review/%s/rfcs/RFC-%04d", p.Slug, int(rfcAuth+1)), bearer(raw), nil)
		if got.body["task_id"] != "rfc-cache" || got.body["content"] != "# Cache" {
			t.Fatalf("%s", got.raw)
		}
		wantStatus(t, f.do("GET", "/api/v1/review/"+p.Slug+"/rfcs/9999", bearer(raw), nil), 404)
		wantStatus(t, f.do("GET", "/api/v1/review/"+p.Slug+"/rfcs/x", "", nil), 400) // number checked before auth
	})

	t.Run("rejects client rfc_no for an rfc, a kind change and task_id settings", func(t *testing.T) {
		wantStatus(t, post(map[string]any{"task_id": "rfc-x", "kind": "rfc", "rfc_no": 99, "content": "x"}, bearer(raw), p.Slug), 400)
		wantStatus(t, post(map[string]any{"task_id": "rfc-auth", "kind": "task", "content": "x"}, bearer(raw), p.Slug), 400)
		wantStatus(t, post(map[string]any{"task_id": "settings", "content": "x"}, bearer(raw), p.Slug), 400)
		r := f.do("POST", items, bearer(raw), nil, "Content-Type", "text/plain")
		wantStatus(t, r, 415)
		wantStatus(t, f.do("POST", items, bearer(raw), nil), 400)
	})

	t.Run("url is the human review page", func(t *testing.T) {
		if j := getDoc("T-1", bearer(raw)); j.body["url"] != "/review/"+p.Slug+"/T-1" {
			t.Fatalf("%s", j.raw)
		}
	})

	t.Run("approval binds to a revision; a new revision supersedes it", func(t *testing.T) {
		v, _ := Load(ctx, pool, p.ID, Key{TaskID: "T-1"}, false)
		_, err := Decide(ctx, pool, p, reviewer, v.Doc.ID, "approve", 1, "", m)
		wantErr(t, err, 409, "stale")
		if _, err := Decide(ctx, pool, p, reviewer, v.Doc.ID, "approve", 2, "", m); err != nil {
			t.Fatal(err)
		}
		j := getDoc("T-1", bearer(raw))
		if j.body["status"] != "approved" || j.body["approved_is_current"] != true {
			t.Fatalf("%s", j.raw)
		}
		post(map[string]any{"task_id": "T-1", "content": "# Plan A\nv3"}, bearer(raw), p.Slug)
		j = getDoc("T-1", bearer(raw))
		if j.body["status"] != "submitted" || j.body["approved_revision"] != 2.0 || j.body["current_revision"] != 3.0 || j.body["approved_is_current"] != false {
			t.Fatalf("%s", j.raw)
		}
	})

	t.Run("reason and unresolved comments after changes_requested", func(t *testing.T) {
		v, _ := Load(ctx, pool, p.ID, Key{TaskID: "T-1"}, false)
		c, err := AddComment(ctx, pool, p, reviewer, v.Doc.ID, "Add a rollback step", m)
		if err != nil {
			t.Fatal(err)
		}
		c2, _ := AddComment(ctx, pool, p, reviewer, v.Doc.ID, "Typo", m)
		if _, err := ResolveComment(ctx, pool, p, reviewer, c2.ID, true); err != nil {
			t.Fatal(err)
		}
		_, err = ResolveComment(ctx, pool, other, owner, c.ID, true) // comment of another project
		wantErr(t, err, 404, "not_found")
		_, err = Decide(ctx, pool, p, reviewer, v.Doc.ID, "request_changes", 3, " ", m)
		wantErr(t, err, 400, "invalid")
		if _, err := Decide(ctx, pool, p, reviewer, v.Doc.ID, "request_changes", 3, "Missing rollback", m); err != nil {
			t.Fatal(err)
		}
		j := f.do("GET", items+"/T-1?history", bearer(raw), nil)
		d := j.body["decision"].(map[string]any)
		if j.body["status"] != "changes_requested" || d["reason"] != "Missing rollback" || d["revision"] != 3.0 || j.body["open_comments"] != 1.0 {
			t.Fatalf("%s", j.raw)
		}
		if len(j.body["decisions"].([]any)) != 2 || len(j.body["comments"].([]any)) != 2 {
			t.Fatalf("%s", j.raw)
		}
	})

	t.Run("only reviewers decide; token-submitted work can be approved by the key owner", func(t *testing.T) {
		v, _ := Load(ctx, pool, p.ID, Key{TaskID: "rfc-auth"}, false)
		_, err := Decide(ctx, pool, p, viewer, v.Doc.ID, "approve", 1, "", m)
		wantErr(t, err, 403, "forbidden")
		_, err = AddComment(ctx, pool, p, viewer, v.Doc.ID, "hi", m)
		wantErr(t, err, 403, "forbidden")
		if _, err := Decide(ctx, pool, p, owner, v.Doc.ID, "approve", 1, "", m); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("self-approval of a session submit is blocked unless the project allows it", func(t *testing.T) {
		r, err := Submit(ctx, pool, p, access.UserActor(owner), map[string]any{"task_id": "T-self", "content": "mine"}, m)
		if err != nil {
			t.Fatal(err)
		}
		_, err = Decide(ctx, pool, p, owner, r.Doc.ID, "approve", 1, "", m)
		wantErr(t, err, 403, "self_approval")
		if _, err := Decide(ctx, pool, p, reviewer, r.Doc.ID, "approve", 1, "", m); err != nil {
			t.Fatal(err)
		}
		yes := true
		p2, err := UpdateProject(ctx, pool, other, owner, nil, &yes, m)
		if err != nil || !p2.AllowSelfApproval || p2.Name != "Other" {
			t.Fatal(p2, err)
		}
		r, _ = Submit(ctx, pool, p2, access.UserActor(owner), map[string]any{"task_id": "T-self", "content": "mine"}, m)
		if _, err := Decide(ctx, pool, p2, owner, r.Doc.ID, "approve", 1, "", m); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("audits with workspace_id null and the project slug", func(t *testing.T) {
		rows, err := pool.Query(ctx, `SELECT action, workspace_id IS NULL FROM audit_events WHERE after->>'project' = $1`, p.Slug)
		if err != nil {
			t.Fatal(err)
		}
		seen := map[string]bool{}
		for rows.Next() {
			var a string
			var null bool
			_ = rows.Scan(&a, &null)
			if !null {
				t.Fatalf("%s has a workspace_id", a)
			}
			seen[a] = true
		}
		for _, a := range []string{"review.submit", "review.revise", "review.approve", "review.request_changes", "review.comment", "review_member.add", "token.create"} {
			if !seen[a] {
				t.Errorf("missing audit %s", a)
			}
		}
	})

	t.Run("list filters by status, kind and RFC number", func(t *testing.T) {
		list := func(q string) map[string]float64 {
			r := f.do("GET", items+"?"+q, bearer(raw), nil)
			wantStatus(t, r, 200)
			out := map[string]float64{}
			for _, x := range r.body["reviews"].([]any) {
				x := x.(map[string]any)
				out[x["task_id"].(string)] = x["open_comments"].(float64)
			}
			return out
		}
		keys := func(m map[string]float64) string {
			var k []string
			for s := range m {
				k = append(k, s)
			}
			sort.Strings(k)
			return strings.Join(k, ",")
		}
		if list("")["T-1"] != 1 {
			t.Fatal("open comments")
		}
		if got := keys(list("kind=rfc")); got != "rfc-auth,rfc-cache" {
			t.Fatal(got)
		}
		if got := keys(list("status=changes_requested")); got != "T-1" {
			t.Fatal(got)
		}
		post(map[string]any{"task_id": "T-ref", "rfc_no": rfcAuth, "content": "implements it"}, bearer(raw), p.Slug)
		if got := keys(list(fmt.Sprintf("rfc_no=RFC-%d", int(rfcAuth)))); got != "T-ref,rfc-auth" {
			t.Fatal(got)
		}
		wantStatus(t, f.do("GET", items+"?status=nope", bearer(raw), nil), 400)
		wantStatus(t, f.do("GET", items+"?rfc_no=0", bearer(raw), nil), 400)
		if n, _ := Counts(ctx, pool, p.ID); n["approved"] != 2 || n["rejected"] != 0 {
			t.Fatal(n)
		}
	})

	t.Run("anonymous 401, workspace keys 403, other project 404", func(t *testing.T) {
		wantStatus(t, getDoc("T-1", ""), 401)
		wantStatus(t, getDoc("T-1", bearer(wsRaw)), 403)
		wantStatus(t, post(map[string]any{"task_id": "T-ws", "content": "x"}, bearer(wsRaw), p.Slug), 403)
		wantStatus(t, getDoc("T-1", bearer("nope")), 401)
		wantStatus(t, getDoc("T-1", bearer(otherRaw)), 404)
		wantStatus(t, f.do("GET", "/api/v1/review/missing-"+tag+"/items", bearer(raw), nil), 404)
		wantStatus(t, post(map[string]any{"task_id": "T-1", "content": "# Other"}, bearer(otherRaw), other.Slug), 201)
		if j := f.do("GET", "/api/v1/review/"+other.Slug+"/items/T-1", bearer(otherRaw), nil); j.body["title"] != "Other" {
			t.Fatal(j.raw)
		}
		if j := getDoc("T-1", bearer(raw)); j.body["title"] != "Plan A" {
			t.Fatal(j.raw)
		}
	})

	t.Run("user-level keys by project role; viewers cannot submit", func(t *testing.T) {
		wantStatus(t, getDoc("T-1", bearer(ownerKey)), 200)
		wantStatus(t, getDoc("T-1", bearer(viewerKey)), 200)
		wantStatus(t, post(map[string]any{"task_id": "T-viewer", "content": "x"}, bearer(viewerKey), p.Slug), 403)
		outsider := f.userKey(f.user("rv-out-" + tag + "@example.test"))
		wantStatus(t, getDoc("T-1", bearer(outsider)), 404)
	})

	t.Run("member's user-level key as HTTP Basic", func(t *testing.T) {
		k, _ := access.TokenByHash(ctx, pool, ownerKey)
		basic := func(secret string) string {
			return "Basic " + base64.StdEncoding.EncodeToString([]byte(k.ID+":"+secret))
		}
		wantStatus(t, getDoc("T-1", basic(ownerKey)), 200)
		wantStatus(t, getDoc("T-1", basic("wrong")), 401)
	})

	t.Run("sessions: members only, viewers cannot submit, CSRF on writes", func(t *testing.T) {
		vs, rs := "cookie:"+f.session(viewer), "cookie:"+f.session(reviewer)
		wantStatus(t, getDoc("T-1", vs), 200)
		wantStatus(t, f.do("GET", "/api/v1/review/"+other.Slug+"/items", vs, nil), 404)
		wantStatus(t, f.do("POST", items, vs, map[string]any{"task_id": "T-s", "content": "x"}, "Origin", "http://example.com"), 403)
		wantStatus(t, f.do("POST", items, rs, map[string]any{"task_id": "T-s", "content": "x"}), 403) // no Origin
		wantStatus(t, f.do("POST", items, rs, map[string]any{"task_id": "T-s", "content": "x"}, "Origin", "http://example.com"), 201)
	})

	t.Run("projects list per caller", func(t *testing.T) {
		r := f.do("GET", "/api/v1/review/projects", bearer(raw), nil)
		if r.raw != fmt.Sprintf(`{"projects":[{"slug":"%s","name":"Review test","role":null,"waiting":null,"web_url":"/review/%s"}]}`, p.Slug, p.Slug) {
			t.Fatal(r.raw)
		}
		r = f.do("GET", "/api/v1/review/projects", bearer(ownerKey), nil)
		if ps := r.body["projects"].([]any); len(ps) != 2 || ps[0].(map[string]any)["role"] != "owner" {
			t.Fatal(r.raw)
		}
		wantStatus(t, f.do("GET", "/api/v1/review/projects", "", nil), 401)
		if n, _ := CountWaiting(ctx, pool, reviewer.ID); n < 1 {
			t.Fatal("waiting")
		}
	})

	t.Run("members: at least one owner; keys revoke", func(t *testing.T) {
		wantErr(t, SetMemberRole(ctx, pool, p, owner, owner.ID, "reviewer", m), 400, "invalid")
		wantErr(t, RemoveMember(ctx, pool, p, owner, owner.ID, m), 400, "invalid")
		if err := SetMemberRole(ctx, pool, p, owner, viewer.ID, "reviewer", m); err != nil {
			t.Fatal(err)
		}
		if err := RemoveMember(ctx, pool, p, owner, viewer.ID, m); err != nil {
			t.Fatal(err)
		}
		if ms, _ := ListMembers(ctx, pool, p.ID); len(ms) != 2 {
			t.Fatal(ms)
		}
		toks, _ := ListProjectTokens(ctx, pool, p.ID)
		if len(toks) != 1 || strings.Join(toks[0].Scopes, ",") != "read,write" {
			t.Fatal(toks)
		}
		if err := RevokeProjectToken(ctx, pool, p, owner, toks[0].ID, m); err != nil {
			t.Fatal(err)
		}
		wantErr(t, RevokeProjectToken(ctx, pool, p, owner, toks[0].ID, m), 404, "not_found")
		wantStatus(t, getDoc("T-1", bearer(raw)), 401)
	})

	t.Run("workspace review: linked project, workspace members and keys", func(t *testing.T) {
		wsItems := "/api/v1/w/rv-ws-" + tag + "/review/items"
		r := f.do("POST", wsItems, bearer(wsRaw), map[string]any{"task_id": "T-ws", "content": "# Docs update\nv1"})
		wantStatus(t, r, 201)
		lp, err := store.One[store.ReviewProject](ctx, pool, `SELECT * FROM review_projects WHERE workspace_id = $1`, wsID)
		if err != nil || lp == nil || lp.Slug != "rv-ws-"+tag || lp.ID == p.ID {
			t.Fatal(lp, err)
		}
		if r.body["url"] != ReviewPath(lp.Slug, "T-ws") {
			t.Fatal(r.raw)
		}
		// Same project by its own slug; the workspace key reaches only this one.
		wantStatus(t, f.do("GET", "/api/v1/review/"+lp.Slug+"/items/T-ws", bearer(wsRaw), nil), 200)
		wantStatus(t, f.do("GET", "/api/v1/review/projects", bearer(wsRaw), nil), 200)

		// Workspace role decides: viewer reads, cannot write; non-member 404.
		testdb.Member(t, pool, wsID, viewer.ID, "viewer")
		wantStatus(t, f.do("GET", wsItems+"/T-ws", bearer(viewerKey), nil), 200)
		wantStatus(t, f.do("POST", wsItems, bearer(viewerKey), map[string]any{"task_id": "T-v", "content": "x"}), 403)
		wantStatus(t, f.do("GET", wsItems+"/T-ws", "cookie:"+f.session(reviewer), nil), 404)
		testdb.Member(t, pool, wsID, reviewer.ID, "reviewer")
		if role, _ := GetRole(ctx, pool, lp.ID, reviewer.ID); role != "reviewer" {
			t.Fatal(role)
		}
		if _, err := Decide(ctx, pool, lp, reviewer, lpDoc(t, ctx, pool, lp.ID), "approve", 1, "", m); err != nil {
			t.Fatal(err)
		}

		// Another workspace's key: 404 here. Group-scoped key: 403. Unknown workspace: 404.
		ws2 := testdb.Workspace(t, pool, "rv-ws2-"+tag, "private", false, owner.ID)
		ws2Raw := "at_ws2_" + tag + testdb.Uniq()
		if _, err := pool.Exec(ctx, `INSERT INTO api_tokens (workspace_id, name, token_hash, prefix, scopes, group_scope, created_by)
			VALUES ($1,'rv-ws2',$2,$3,'{read,write}','{g}',$4)`, wsID, access.SHA256(ws2Raw), ws2Raw[:10], owner.ID); err != nil {
			t.Fatal(err)
		}
		wantStatus(t, f.do("GET", wsItems+"/T-ws", bearer(ws2Raw), nil), 403)
		wantStatus(t, f.do("GET", "/api/v1/w/rv-ws2-"+tag+"/review/items", bearer(wsRaw), nil), 404)
		wantStatus(t, f.do("GET", "/api/v1/w/nope-"+tag+"/review/items", bearer(ownerKey), nil), 404)

		// Slug taken by a standalone project: the linked one gets slug-<id prefix>.
		if _, err := CreateProject(ctx, pool, owner, "rv-ws2-"+tag, "squatter", m); err != nil {
			t.Fatal(err)
		}
		ws2p, err := store.One[store.Workspace](ctx, pool, `SELECT * FROM workspaces WHERE id = $1`, ws2)
		if err != nil {
			t.Fatal(err)
		}
		lp2, err := LinkedProject(ctx, pool, ws2p)
		if err != nil || lp2.Slug != "rv-ws2-"+tag+"-"+ws2[:8] {
			t.Fatal(lp2, err)
		}
		if again, _ := LinkedProject(ctx, pool, ws2p); again.ID != lp2.ID {
			t.Fatal("LinkedProject must be idempotent")
		}
	})

	t.Run("survives deleting a document workspace", func(t *testing.T) {
		if _, err := pool.Exec(ctx, `DELETE FROM workspaces WHERE id = $1`, wsID); err != nil {
			t.Fatal(err)
		}
		if rows, _ := List(ctx, pool, p.ID, Filter{}, 200); len(rows) < 5 {
			t.Fatal(len(rows))
		}
	})
}

func lpDoc(t *testing.T, ctx context.Context, pool *pgxpool.Pool, projectID string) string {
	t.Helper()
	v, err := Load(ctx, pool, projectID, Key{TaskID: "T-ws"}, false)
	if err != nil || v == nil {
		t.Fatal(v, err)
	}
	return v.Doc.ID
}
