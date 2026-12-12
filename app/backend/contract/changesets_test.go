package contract

import (
	"strconv"
	"strings"
	"testing"
)

// Changesets: submit (apply / pending), idempotency, conflicts, validation, list, detail.

func TestChangesetApply(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)

	m := c.submit(t, w, h, 201, "ingest: docs", groupCreate("docs", "Docs"), upsert("docs/intro", "# Intro\n", nil), upsert("index", "# Home\n", nil))
	keys(t, m, "changeset", "status", "revisions", "replayed", "review_url")
	cs := obj(t, m["changeset"], "changeset")
	keys(t, cs, "id", "number", "status", "message", "author_type", "author", "created_at", "decided_at", "decision_note")
	isUUID(t, cs["id"], "changeset.id")
	eq(t, cs["number"], 1, "number")
	eq(t, cs["status"], "applied", "changeset.status")
	eq(t, cs["message"], "ingest: docs", "message")
	eq(t, cs["author_type"], "token", "author_type")
	eq(t, cs["author"], "token:"+tk.name, "author")
	isISO(t, cs["created_at"], "created_at")
	eq(t, cs["decided_at"], nil, "decided_at")
	eq(t, cs["decision_note"], nil, "decision_note")
	eq(t, m["status"], "published", "status")
	eq(t, m["replayed"], false, "replayed")
	eq(t, m["review_url"], nil, "review_url")
	revs := arr(t, m["revisions"], "revisions")
	if len(revs) != 2 {
		t.Fatalf("revisions %v", revs)
	}
	r0 := obj(t, revs[0], "rev")
	keys(t, r0, "path", "revision_id", "number")
	eq(t, r0["path"], "docs/intro", "op order")
	isUUID(t, r0["revision_id"], "revision_id")
	eq(t, r0["number"], 1, "rev number")
	eq(t, obj(t, revs[1], "rev")["path"], "index", "op order")

	// Numbers increase per workspace.
	m = c.submit(t, w, h, 201, "second", upsert("two", "2\n", nil))
	eq(t, obj(t, m["changeset"], "cs")["number"], 2, "second number")

	// Detail of an applied changeset: diff against the previous revision.
	d := c.do(t, "GET", wsPath(w, "/changesets/1"), nil, h).ok(t, 200)
	keys(t, d, "changeset", "files")
	eq(t, obj(t, d["changeset"], "cs")["id"], cs["id"], "detail id")
	files := arr(t, d["files"], "files")
	if len(files) != 3 {
		t.Fatalf("files %v", files)
	}
	f0 := obj(t, files[0], "file")
	keys(t, f0, "seq", "op", "kind", "path", "new_path", "group", "old_content", "new_content", "base_revision", "live_revision", "stale", "summary")
	eq(t, f0, map[string]any{"seq": 0, "op": "group.create", "kind": "group", "path": nil, "new_path": nil, "group": "docs", "old_content": nil, "new_content": nil, "base_revision": nil, "live_revision": nil, "stale": false, "summary": "Create group 'docs' (Docs)"}, "group file")
	f1 := obj(t, files[1], "file")
	eq(t, f1["seq"], 1, "seq")
	eq(t, f1["op"], "upsert", "op")
	eq(t, f1["kind"], "added", "kind")
	eq(t, f1["path"], "docs/intro", "path")
	eq(t, f1["old_content"], nil, "old_content")
	eq(t, f1["new_content"], "# Intro\n", "new_content")
	eq(t, f1["base_revision"], nil, "base_revision")
	eq(t, f1["live_revision"], r0["revision_id"], "live_revision")
	eq(t, f1["stale"], false, "stale")
	eq(t, f1["summary"], nil, "summary")

	// Modified page shows the old content.
	m = c.submit(t, w, h, 201, "edit", upsert("docs/intro", "# Intro 2\n", r0["revision_id"]))
	n := obj(t, m["changeset"], "cs")["number"].(float64)
	d = c.do(t, "GET", wsPath(w, "/changesets/"+strconv.Itoa(int(n))), nil, h).ok(t, 200)
	f := obj(t, arr(t, d["files"], "files")[0], "file")
	eq(t, f["kind"], "modified", "kind")
	eq(t, f["old_content"], "# Intro\n", "old_content")
	eq(t, f["new_content"], "# Intro 2\n", "new_content")

	c.do(t, "GET", wsPath(w, "/changesets/999"), nil, h).apiErr(t, 404, "not_found", "Changeset not found")
	c.do(t, "GET", wsPath(w, "/changesets/abc"), nil, h).apiErr(t, 404, "not_found", "Changeset not found")
}

func TestChangesetList(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)
	c.submit(t, w, h, 201, "one", upsert("a", "a\n", nil), upsert("b", "b\n", nil))
	c.submit(t, w, h, 201, "two", upsert("c", "c\n", nil))

	m := c.do(t, "GET", wsPath(w, "/changesets"), nil, h).ok(t, 200)
	keys(t, m, "changesets", "next_before")
	eq(t, m["next_before"], nil, "next_before")
	list := arr(t, m["changesets"], "changesets")
	if len(list) != 2 {
		t.Fatalf("list %v", list)
	}
	top := obj(t, list[0], "cs")
	keys(t, top, "id", "number", "status", "message", "author_type", "author", "created_at", "decided_at", "decision_note", "ops")
	eq(t, top["number"], 2, "newest first")
	eq(t, top["ops"], 1, "ops count")
	eq(t, obj(t, list[1], "cs")["ops"], 2, "ops count")

	// Paging: limit + before cursor.
	m = c.do(t, "GET", wsPath(w, "/changesets?limit=1"), nil, h).ok(t, 200)
	eq(t, len(arr(t, m["changesets"], "cs")), 1, "limit")
	eq(t, m["next_before"], 2, "next_before")
	m = c.do(t, "GET", wsPath(w, "/changesets?limit=1&before=2"), nil, h).ok(t, 200)
	eq(t, obj(t, arr(t, m["changesets"], "cs")[0], "cs")["number"], 1, "before cursor")

	m = c.do(t, "GET", wsPath(w, "/changesets?status=pending"), nil, h).ok(t, 200)
	eq(t, m["changesets"], []any{}, "pending filter")
	m = c.do(t, "GET", wsPath(w, "/changesets?status=applied"), nil, h).ok(t, 200)
	eq(t, len(arr(t, m["changesets"], "cs")), 2, "applied filter")
	c.do(t, "GET", wsPath(w, "/changesets?status=bogus"), nil, h).apiErr(t, 400, "invalid", "status must be one of pending, applied, rejected, changes_requested")
}

func TestChangesetIdempotency(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw).with("Idempotency-Key", "key-"+randHex(4))
	body := map[string]any{"message": "once", "ops": []any{upsert("p", "p\n", nil)}}

	first := c.do(t, "POST", wsPath(w, "/changesets"), body, h).ok(t, 201)
	again := c.do(t, "POST", wsPath(w, "/changesets"), body, h).ok(t, 200)
	eq(t, again["replayed"], true, "replayed")
	eq(t, again["changeset"], first["changeset"], "same changeset")
	eq(t, again["revisions"], first["revisions"], "same revisions")
	eq(t, again["status"], "published", "status")

	// Same key with a different body still replays the first result.
	other := map[string]any{"message": "different", "ops": []any{upsert("q", "q\n", nil)}}
	again = c.do(t, "POST", wsPath(w, "/changesets"), other, h).ok(t, 200)
	eq(t, obj(t, again["changeset"], "cs")["message"], "once", "replayed message")
	c.do(t, "GET", wsPath(w, "/pages/q"), nil, bearer(tk.raw)).apiErr(t, 404, "not_found", "Page 'q' not found")
}

func TestChangesetConflicts(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)
	b := c.submit(t, w, h, 201, "create", upsert("index", "v1\n", nil))
	r1 := revisionID(t, b, "index")
	b = c.submit(t, w, h, 201, "update", upsert("index", "v2\n", r1))
	r2 := revisionID(t, b, "index")

	// Stale base.
	res := c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "stale", "ops": []any{upsert("index", "v3\n", r1)}}, h)
	e := res.apiErr(t, 409, "conflict", "1 operation(s) conflict with the current workspace state")
	eq(t, e["details"], []any{map[string]any{"seq": 0, "path": "index", "expected": r1, "current": r2, "reason": "page changed since base revision"}}, "details")

	// Create over an existing page, update of a missing page, plus an ok op: all conflicts reported, nothing written.
	res = c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "multi", "ops": []any{
		upsert("fresh", "x\n", nil),
		upsert("index", "again\n", nil),
		upsert("missing", "m\n", r1),
	}}, h)
	e = res.apiErr(t, 409, "conflict", "2 operation(s) conflict with the current workspace state")
	eq(t, e["details"], []any{
		map[string]any{"seq": 1, "path": "index", "expected": nil, "current": r2, "reason": "page already exists"},
		map[string]any{"seq": 2, "path": "missing", "expected": r1, "current": nil, "reason": "page does not exist"},
	}, "details")
	c.do(t, "GET", wsPath(w, "/pages/fresh"), nil, h).apiErr(t, 404, "not_found", "Page 'fresh' not found")
	m := c.do(t, "GET", wsPath(w, "/changesets"), nil, h).ok(t, 200)
	eq(t, len(arr(t, m["changesets"], "cs")), 2, "no changeset written on conflict")

	// Page vs folder clash.
	c.submit(t, w, h, 201, "g", groupCreate("g", "G"), upsert("g/a", "a\n", nil))
	e = c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "clash", "ops": []any{upsert("g/a/b", "b\n", nil)}}, h).apiErr(t, 409, "conflict", "")
	eq(t, e["details"], []any{map[string]any{"seq": 0, "path": "g/a/b", "expected": nil, "current": nil, "reason": "folder 'g/a' is already a page (move it to 'g/a/index' first)"}}, "clash details")

	// Group create twice.
	e = c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "dup", "ops": []any{groupCreate("g", "G again")}}, h).apiErr(t, 409, "conflict", "")
	d := obj(t, arr(t, e["details"], "details")[0], "detail")
	eq(t, d["reason"], "group already exists", "reason")
	eq(t, d["group"], "g", "group")
	isUUID(t, d["current"], "current")
}

func TestChangesetValidation(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)
	post := func(body any) *response { return c.do(t, "POST", wsPath(w, "/changesets"), body, h) }

	e := post(map[string]any{"ops": []any{upsert("a", "a", nil)}}).apiErr(t, 400, "invalid", "Invalid changeset")
	d := arr(t, e["details"], "details")
	eq(t, obj(t, d[0], "detail")["path"], "message", "zod path")
	if _, ok := obj(t, d[0], "detail")["message"].(string); !ok {
		t.Fatalf("detail.message missing: %v", d)
	}
	e = post(map[string]any{"message": "m", "ops": []any{}}).apiErr(t, 400, "invalid", "Invalid changeset")
	eq(t, obj(t, arr(t, e["details"], "d")[0], "detail")["path"], "ops", "zod path")
	post(map[string]any{"message": "m", "ops": []any{upsert("a", "a", "not-a-uuid")}}).apiErr(t, 400, "invalid", "Invalid changeset")
	post(map[string]any{"message": "m", "ops": []any{map[string]any{"op": "explode", "path": "a"}}}).apiErr(t, 400, "invalid", "Invalid changeset")

	e = post(map[string]any{"message": "m", "ops": []any{upsert("Bad Path", "a", nil)}}).apiErr(t, 400, "invalid_path", "Invalid page path 'Bad Path'")
	eq(t, e["details"], map[string]any{"seq": 0, "path": "Bad Path"}, "details")
	post(map[string]any{"message": "m", "ops": []any{upsert("a/b/c/d/e/f", "a", nil)}}).apiErr(t, 400, "invalid_path", "Invalid page path 'a/b/c/d/e/f'")
	e = post(map[string]any{"message": "m", "ops": []any{upsert("settings", "a", nil)}}).apiErr(t, 400, "invalid_path", "Path 'settings' is reserved for workspace pages")
	eq(t, e["details"], map[string]any{"seq": 0, "path": "settings"}, "details")
	e = post(map[string]any{"message": "m", "ops": []any{upsert("a", "1", nil), upsert("a", "2", nil)}}).apiErr(t, 400, "invalid", "Path 'a' is used by more than one operation (ops 0 and 1)")
	eq(t, e["details"], map[string]any{"seq": 1, "path": "a"}, "details")
	e = post(map[string]any{"message": "m", "ops": []any{groupCreate("Bad_Group", "x")}}).apiErr(t, 400, "invalid_group", "Invalid group slug 'Bad_Group': Use a-z, 0-9 and hyphens.")
	eq(t, e["details"], map[string]any{"seq": 0, "group": "Bad_Group"}, "details")
	post(map[string]any{"message": "m", "ops": []any{groupCreate("audit", "x")}}).apiErr(t, 400, "invalid_group", "Group slug 'audit' is reserved for workspace pages")

	e = post(map[string]any{"message": "m", "ops": []any{upsert("a", "---\n- just\n- a list\n---\nbody", nil)}}).apiErr(t, 400, "invalid_frontmatter", "Frontmatter must be a YAML mapping in 'a'")
	eq(t, e["details"], map[string]any{"path": "a"}, "details")
	post(map[string]any{"message": "m", "ops": []any{upsert("a", "---\ntitle: [unclosed\n---\nbody", nil)}}).apiErr(t, 400, "invalid_frontmatter", "")

	e = post(map[string]any{"message": "m", "ops": []any{upsert("nogroup/page", "a", nil)}}).apiErr(t, 400, "group_not_found", "Group 'nogroup' does not exist (create it with group.create first)")
	eq(t, e["details"], map[string]any{"seq": 0, "group": "nogroup"}, "details")

	c.raw(t, "POST", wsPath(w, "/changesets"), strings.NewReader(`{"message":"m"}`), "text/plain", h).apiErr(t, 415, "unsupported_media_type", "Content-Type must be application/json")
	c.raw(t, "POST", wsPath(w, "/changesets"), strings.NewReader(`{not json`), "application/json", h).apiErr(t, 400, "invalid", "Body is not valid JSON")
}

// Review on: a token write becomes a pending changeset; nothing goes live.
func TestChangesetPendingReview(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{review: true})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)

	m := c.submit(t, w, h, 201, "proposal", upsert("index", "# Home\n", nil))
	cs := obj(t, m["changeset"], "changeset")
	eq(t, cs["status"], "pending", "changeset.status")
	eq(t, m["status"], "pending_review", "status")
	eq(t, m["revisions"], []any{}, "revisions")
	eq(t, m["replayed"], false, "replayed")
	eq(t, m["review_url"], "/"+w.owner.username+"/"+w.slug+"/review/1", "review_url")
	c.do(t, "GET", wsPath(w, "/pages/index"), nil, h).apiErr(t, 404, "not_found", "Page 'index' not found")

	m = c.do(t, "GET", wsPath(w, "/changesets?status=pending"), nil, h).ok(t, 200)
	list := arr(t, m["changesets"], "changesets")
	if len(list) != 1 || obj(t, list[0], "cs")["number"] != float64(1) {
		t.Fatalf("pending list %v", list)
	}
	d := c.do(t, "GET", wsPath(w, "/changesets/1"), nil, h).ok(t, 200)
	eq(t, obj(t, d["changeset"], "cs")["status"], "pending", "detail status")
	f := obj(t, arr(t, d["files"], "files")[0], "file")
	eq(t, f["kind"], "added", "kind")
	eq(t, f["new_content"], "# Home\n", "new_content")
	eq(t, f["live_revision"], nil, "live_revision")
	eq(t, f["stale"], false, "stale")

	// A pending submission is dry-run: conflicts are rejected up front.
	c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "bad", "ops": []any{upsert("missing", "m\n", "00000000-0000-0000-0000-000000000000")}}, h).apiErr(t, 409, "conflict", "1 operation(s) conflict with the current workspace state")

	// Human admin (session) applies directly even with review on.
	sess := seedSession(t, w.owner, false)
	m = c.submit(t, w, cookie(sess).with("Origin", c.origin()), 201, "admin edit", upsert("index", "# Admin\n", nil))
	eq(t, obj(t, m["changeset"], "cs")["status"], "applied", "admin applies")
	eq(t, obj(t, m["changeset"], "cs")["author_type"], "user", "author_type")
	eq(t, obj(t, m["changeset"], "cs")["author"], w.owner.email, "author")
	eq(t, m["status"], "published", "status")

	// The pending changeset now targets a live page: preview flags it stale.
	d = c.do(t, "GET", wsPath(w, "/changesets/1"), nil, h).ok(t, 200)
	f = obj(t, arr(t, d["files"], "files")[0], "file")
	eq(t, f["kind"], "modified", "kind vs live")
	eq(t, f["old_content"], "# Admin\n", "old_content vs live")
	eq(t, f["stale"], true, "stale")
	isUUID(t, f["live_revision"], "live_revision")
}
