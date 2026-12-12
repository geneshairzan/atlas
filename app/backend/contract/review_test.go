package contract

import (
	"encoding/base64"
	"strings"
	"testing"
)

// ATLAS Review: /api/v1/review/projects and /api/v1/review/{project}/...

func reviewPath(p project, rest string) string { return "/api/v1/review/" + p.slug + rest }

var reviewListKeys = []string{"id", "url", "task_id", "kind", "rfc_no", "rfc", "title", "status", "current_revision", "approved_revision", "approved_is_current", "open_comments", "updated_at"}

func TestReviewProjects(t *testing.T) {
	c := newClient(t)
	u := seedUser(t)
	a := seedProject(t)
	b := seedProject(t)
	addReviewMember(t, a, u, "owner")
	addReviewMember(t, b, u, "viewer")
	key := seedToken(t, tokOpt{user: u.id})
	ptk := seedToken(t, tokOpt{project: a.id})

	// One submitted document in a.
	c.do(t, "POST", reviewPath(a, "/items"), map[string]any{"task_id": "T-1", "content": "# One\n"}, bearer(ptk.raw)).ok(t, 201)

	want := []any{
		map[string]any{"slug": a.slug, "name": a.name, "role": "owner", "waiting": 1, "web_url": "/review/" + a.slug},
		map[string]any{"slug": b.slug, "name": b.name, "role": "viewer", "waiting": 0, "web_url": "/review/" + b.slug},
	}
	if a.name > b.name {
		want[0], want[1] = want[1], want[0]
	}
	m := c.do(t, "GET", "/api/v1/review/projects", nil, bearer(key.raw)).ok(t, 200)
	eq(t, m, map[string]any{"projects": want}, "user key projects (by name)")
	m = c.do(t, "GET", "/api/v1/review/projects", nil, cookie(seedSession(t, u, false))).ok(t, 200)
	eq(t, m, map[string]any{"projects": want}, "session projects")

	m = c.do(t, "GET", "/api/v1/review/projects", nil, bearer(ptk.raw)).ok(t, 200)
	eq(t, m, map[string]any{"projects": []any{map[string]any{"slug": a.slug, "name": a.name, "role": nil, "waiting": nil, "web_url": "/review/" + a.slug}}}, "project key")

	w := seedWorkspace(t, wsOpt{})
	wtk := seedToken(t, tokOpt{workspace: w.id})
	// A workspace key sees its workspace's linked review project (created on first use, same slug).
	m = c.do(t, "GET", "/api/v1/review/projects", nil, bearer(wtk.raw)).ok(t, 200)
	eq(t, m, map[string]any{"projects": []any{map[string]any{"slug": w.slug, "name": w.name, "role": nil, "waiting": nil, "web_url": "/review/" + w.slug}}}, "workspace key")
	m = c.do(t, "POST", "/api/v1/w/"+w.slug+"/review/items", map[string]any{"task_id": "W-1", "content": "# Docs update\n"}, bearer(wtk.raw)).ok(t, 201)
	eq(t, m["url"], "/review/"+w.slug+"/W-1", "workspace review url")
	c.do(t, "GET", reviewPath(a, "/items/T-1"), nil, bearer(wtk.raw)).apiErr(t, 403, "forbidden", "Workspace tokens cannot access review")
	c.do(t, "GET", "/api/v1/review/projects", nil, nil).apiErr(t, 401, "unauthorized", "Authentication required")
	c.do(t, "GET", "/api/v1/review/projects", nil, bearer("at_unknown")).apiErr(t, 401, "unauthorized", "Invalid token")
}

func TestReviewSubmitAndRead(t *testing.T) {
	c := newClient(t)
	p := seedProject(t)
	ptk := seedToken(t, tokOpt{project: p.id})
	h := bearer(ptk.raw)

	m := c.do(t, "POST", reviewPath(p, "/items"), map[string]any{"task_id": "PLAN-1", "content": "# Plan A\n\nDo it.\n"}, h).ok(t, 201)
	keys(t, m, "id", "url", "task_id", "kind", "rfc_no", "rfc", "title", "status", "current_revision", "approved_revision", "approved_is_current", "updated_at", "open_comments", "decision", "comments", "revision_created")
	id := isUUID(t, m["id"], "id")
	eq(t, m["url"], "/review/"+p.slug+"/PLAN-1", "url")
	eq(t, m["task_id"], "PLAN-1", "task_id")
	eq(t, m["kind"], "task", "kind")
	eq(t, m["rfc_no"], nil, "rfc_no")
	eq(t, m["rfc"], nil, "rfc")
	eq(t, m["title"], "Plan A", "title")
	eq(t, m["status"], "submitted", "status")
	eq(t, m["current_revision"], 1, "current_revision")
	eq(t, m["approved_revision"], nil, "approved_revision")
	eq(t, m["approved_is_current"], false, "approved_is_current")
	isISO(t, m["updated_at"], "updated_at")
	eq(t, m["open_comments"], 0, "open_comments")
	eq(t, m["decision"], nil, "decision")
	eq(t, m["comments"], []any{}, "comments")
	eq(t, m["revision_created"], true, "revision_created")

	// Identical content: no new revision.
	m = c.do(t, "POST", reviewPath(p, "/items"), map[string]any{"task_id": "PLAN-1", "content": "# Plan A\n\nDo it.\n"}, h).ok(t, 200)
	eq(t, m["revision_created"], false, "no-op resubmit")
	eq(t, m["current_revision"], 1, "current_revision")
	// New content: revision 2, title follows.
	m = c.do(t, "POST", reviewPath(p, "/items"), map[string]any{"task_id": "PLAN-1", "content": "# Plan B\n"}, h).ok(t, 200)
	eq(t, m["revision_created"], true, "revise")
	eq(t, m["current_revision"], 2, "current_revision")
	eq(t, m["title"], "Plan B", "title")
	eq(t, m["id"], id, "same document")

	m = c.do(t, "GET", reviewPath(p, "/items/PLAN-1"), nil, h).ok(t, 200)
	keys(t, m, "id", "url", "task_id", "kind", "rfc_no", "rfc", "title", "status", "current_revision", "approved_revision", "approved_is_current", "updated_at", "open_comments", "decision", "comments", "content")
	eq(t, m["content"], "# Plan B\n", "content")
	m = c.do(t, "GET", reviewPath(p, "/items/PLAN-1?history=1"), nil, h).ok(t, 200)
	eq(t, m["decisions"], []any{}, "decisions")
	c.do(t, "GET", reviewPath(p, "/items/NOPE"), nil, h).apiErr(t, 404, "not_found", "Document not found")

	// A human decision and a comment (seeded: deciding is UI-only) show up in the read model.
	reviewer := seedUser(t)
	exec(t, `insert into review_decisions (document_id, rev, status, reason, reviewer_id, reviewer_label) values ($1, 2, 'approved', '', $2, $3)`, id, reviewer.id, reviewer.email)
	exec(t, `update review_documents set status = 'approved', approved_rev = 2 where id = $1`, id)
	exec(t, `insert into review_comments (document_id, rev, body, author_id, author_label) values ($1, 2, 'Looks good', $2, $3)`, id, reviewer.id, reviewer.email)
	m = c.do(t, "GET", reviewPath(p, "/items/PLAN-1?history=1"), nil, h).ok(t, 200)
	eq(t, m["status"], "approved", "status")
	eq(t, m["approved_revision"], 2, "approved_revision")
	eq(t, m["approved_is_current"], true, "approved_is_current")
	eq(t, m["open_comments"], 1, "open_comments")
	dec := obj(t, m["decision"], "decision")
	keys(t, dec, "revision", "status", "reason", "reviewer", "at")
	eq(t, dec["revision"], 2, "decision.revision")
	eq(t, dec["status"], "approved", "decision.status")
	eq(t, dec["reason"], "", "decision.reason")
	eq(t, dec["reviewer"], reviewer.email, "decision.reviewer")
	isISO(t, dec["at"], "decision.at")
	eq(t, m["decisions"], []any{dec}, "decisions")
	cm := obj(t, arr(t, m["comments"], "comments")[0], "comment")
	keys(t, cm, "id", "revision", "body", "author", "resolved", "at")
	if _, ok := cm["id"].(float64); !ok {
		t.Fatalf("comment id %v", cm["id"])
	}
	eq(t, cm["revision"], 2, "comment.revision")
	eq(t, cm["body"], "Looks good", "comment.body")
	eq(t, cm["author"], reviewer.email, "comment.author")
	eq(t, cm["resolved"], false, "comment.resolved")
	isISO(t, cm["at"], "comment.at")

	// A new revision returns the document to submitted; the approval no longer holds.
	m = c.do(t, "POST", reviewPath(p, "/items"), map[string]any{"task_id": "PLAN-1", "content": "# Plan C\n"}, h).ok(t, 200)
	eq(t, m["status"], "submitted", "status after revise")
	eq(t, m["approved_revision"], 2, "approved_revision kept")
	eq(t, m["approved_is_current"], false, "approved_is_current")
}

func TestReviewRFCsAndList(t *testing.T) {
	c := newClient(t)
	p := seedProject(t)
	ptk := seedToken(t, tokOpt{project: p.id})
	h := bearer(ptk.raw)
	post := func(body map[string]any) *response { return c.do(t, "POST", reviewPath(p, "/items"), body, h) }

	m := post(map[string]any{"task_id": "rfc-a", "kind": "rfc", "content": "---\ntitle: First RFC\n---\nBody\n"}).ok(t, 201)
	eq(t, m["rfc_no"], 1, "rfc_no")
	eq(t, m["rfc"], "RFC-0001", "rfc")
	eq(t, m["title"], "First RFC", "title")
	m = post(map[string]any{"task_id": "rfc-b", "kind": "rfc", "content": "# Second\n"}).ok(t, 201)
	eq(t, m["rfc_no"], 2, "second rfc_no")
	m = post(map[string]any{"task_id": "task-1", "content": "# Task for RFC 1\n", "rfc_no": 1}).ok(t, 201)
	eq(t, m["kind"], "task", "kind")
	eq(t, m["rfc_no"], 1, "task reference")
	eq(t, m["rfc"], "RFC-0001", "task rfc label")

	for _, n := range []string{"1", "0001", "RFC-0001", "rfc-1"} {
		m = c.do(t, "GET", reviewPath(p, "/rfcs/"+n), nil, h).ok(t, 200)
		eq(t, m["task_id"], "rfc-a", "rfc lookup "+n)
		eq(t, m["content"], "---\ntitle: First RFC\n---\nBody\n", "content")
	}
	c.do(t, "GET", reviewPath(p, "/rfcs/99"), nil, h).apiErr(t, 404, "not_found", "RFC not found")
	// Number is validated before authentication.
	c.do(t, "GET", reviewPath(p, "/rfcs/abc"), nil, h).apiErr(t, 400, "invalid", "RFC number must be a positive integer")
	c.do(t, "GET", reviewPath(p, "/rfcs/0"), nil, nil).apiErr(t, 400, "invalid", "RFC number must be a positive integer")

	m = c.do(t, "GET", reviewPath(p, "/items"), nil, h).ok(t, 200)
	keys(t, m, "reviews")
	list := arr(t, m["reviews"], "reviews")
	eq(t, len(list), 3, "list size")
	first := obj(t, list[0], "item")
	keys(t, first, reviewListKeys...)
	eq(t, first["task_id"], "task-1", "newest first")
	eq(t, first["open_comments"], 0, "open_comments")

	m = c.do(t, "GET", reviewPath(p, "/items?kind=rfc"), nil, h).ok(t, 200)
	eq(t, len(arr(t, m["reviews"], "r")), 2, "kind filter")
	m = c.do(t, "GET", reviewPath(p, "/items?rfc_no=RFC-0001"), nil, h).ok(t, 200)
	eq(t, len(arr(t, m["reviews"], "r")), 2, "rfc_no filter: rfc and referencing task")
	m = c.do(t, "GET", reviewPath(p, "/items?status=approved"), nil, h).ok(t, 200)
	eq(t, m["reviews"], []any{}, "status filter")
	c.do(t, "GET", reviewPath(p, "/items?status=bogus"), nil, h).apiErr(t, 400, "invalid", "status must be one of submitted, changes_requested, approved, rejected")
	c.do(t, "GET", reviewPath(p, "/items?kind=plan"), nil, h).apiErr(t, 400, "invalid", "kind must be task or rfc")
	c.do(t, "GET", reviewPath(p, "/items?rfc_no=0"), nil, h).apiErr(t, 400, "invalid", "rfc_no must be a positive integer")

	// Validation.
	post(map[string]any{"task_id": "rfc-c", "kind": "rfc", "rfc_no": 5, "content": "x"}).apiErr(t, 400, "invalid", "rfc_no is allocated by the server for kind rfc")
	post(map[string]any{"task_id": "rfc-a", "kind": "task", "content": "changed"}).apiErr(t, 400, "invalid", "kind cannot change after creation")
	post(map[string]any{"task_id": "settings", "content": "x"}).apiErr(t, 400, "invalid", "task_id 'settings' is reserved")
	post(map[string]any{"task_id": "has space", "content": "x"}).apiErr(t, 400, "invalid", "task_id must match [A-Za-z0-9._:-]{1,128}")
	post(map[string]any{"task_id": "ok", "content": "   "}).apiErr(t, 400, "invalid", "content is required")
	c.raw(t, "POST", reviewPath(p, "/items"), strings.NewReader("{}"), "text/plain", h).apiErr(t, 415, "unsupported_media_type", "Content-Type must be application/json")
	c.raw(t, "POST", reviewPath(p, "/items"), strings.NewReader("{bad"), "application/json", h).apiErr(t, 400, "invalid", "Body is not valid JSON")
}

func TestReviewAccess(t *testing.T) {
	c := newClient(t)
	p := seedProject(t)
	other := seedProject(t)
	viewer := seedUser(t)
	reviewer := seedUser(t)
	outsider := seedUser(t)
	addReviewMember(t, p, viewer, "viewer")
	addReviewMember(t, p, reviewer, "reviewer")
	item := map[string]any{"task_id": "A-1", "content": "# A\n"}

	// Anonymous, workspace keys, unknown keys.
	c.do(t, "GET", reviewPath(p, "/items"), nil, nil).apiErr(t, 401, "unauthorized", "Authentication required")
	c.do(t, "POST", reviewPath(p, "/items"), item, nil).apiErr(t, 401, "unauthorized", "Authentication required")
	w := seedWorkspace(t, wsOpt{})
	wtk := seedToken(t, tokOpt{workspace: w.id})
	c.do(t, "GET", reviewPath(p, "/items"), nil, bearer(wtk.raw)).apiErr(t, 403, "forbidden", "Workspace tokens cannot access review")
	c.do(t, "GET", reviewPath(p, "/items"), nil, bearer("at_unknown")).apiErr(t, 401, "unauthorized", "Invalid token")
	revoked := seedToken(t, tokOpt{project: p.id, revoked: true})
	c.do(t, "GET", reviewPath(p, "/items"), nil, bearer(revoked.raw)).apiErr(t, 401, "unauthorized", "Invalid token")

	// Project key: own project only; scopes enforced.
	otk := seedToken(t, tokOpt{project: other.id})
	c.do(t, "GET", reviewPath(p, "/items"), nil, bearer(otk.raw)).apiErr(t, 404, "not_found", "Review project not found")
	c.do(t, "GET", "/api/v1/review/"+uniq("missing")+"/items", nil, bearer(otk.raw)).apiErr(t, 404, "not_found", "Review project not found")
	ro := seedToken(t, tokOpt{project: p.id, scopes: []string{"read"}})
	c.do(t, "GET", reviewPath(p, "/items"), nil, bearer(ro.raw)).ok(t, 200)
	c.do(t, "POST", reviewPath(p, "/items"), item, bearer(ro.raw)).apiErr(t, 403, "forbidden", "Token lacks 'write' scope")

	// User-level keys: by project role.
	vk := seedToken(t, tokOpt{user: viewer.id})
	rk := seedToken(t, tokOpt{user: reviewer.id})
	ok := seedToken(t, tokOpt{user: outsider.id})
	c.do(t, "GET", reviewPath(p, "/items"), nil, bearer(vk.raw)).ok(t, 200)
	c.do(t, "POST", reviewPath(p, "/items"), item, bearer(vk.raw)).apiErr(t, 403, "forbidden", "Your role in this review project cannot write with a key")
	c.do(t, "POST", reviewPath(p, "/items"), item, bearer(rk.raw)).ok(t, 201)
	c.do(t, "GET", reviewPath(p, "/items"), nil, bearer(ok.raw)).apiErr(t, 404, "not_found", "Review project not found")
	// HTTP Basic with a user-level key.
	basic := "Basic " + base64.StdEncoding.EncodeToString([]byte(rk.id+":"+rk.raw))
	c.do(t, "GET", reviewPath(p, "/items/A-1"), nil, hdr{"Authorization": basic}).ok(t, 200)
	bad := "Basic " + base64.StdEncoding.EncodeToString([]byte(rk.id+":wrong"))
	c.do(t, "GET", reviewPath(p, "/items"), nil, hdr{"Authorization": bad}).apiErr(t, 401, "unauthorized", "Invalid token")

	// Sessions: members only; viewers cannot submit; reviewers need a same-origin Origin.
	o := c.origin()
	c.do(t, "GET", reviewPath(p, "/items"), nil, cookie(seedSession(t, outsider, false))).apiErr(t, 404, "not_found", "Review project not found")
	sv := cookie(seedSession(t, viewer, false)).with("Origin", o)
	c.do(t, "GET", reviewPath(p, "/items/A-1"), nil, sv).ok(t, 200)
	c.do(t, "POST", reviewPath(p, "/items"), item, sv).apiErr(t, 403, "forbidden", "Viewers cannot submit")
	sr := cookie(seedSession(t, reviewer, false))
	c.do(t, "POST", reviewPath(p, "/items"), item, sr).apiErr(t, 403, "csrf", "Missing Origin header")
	c.do(t, "POST", reviewPath(p, "/items"), item, sr.with("Origin", "http://evil.example")).apiErr(t, 403, "csrf", "Cross-origin request rejected")
	m := c.do(t, "POST", reviewPath(p, "/items"), map[string]any{"task_id": "A-2", "content": "# Two\n"}, sr.with("Origin", o)).ok(t, 201)
	eq(t, m["task_id"], "A-2", "session submit")
}
