package contract

import (
	"net/url"
	"strings"
	"testing"
)

// Workspace info, tree, pages (live, ?revision=, history), search.

func TestWorkspaceInfo(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})

	m := c.do(t, "GET", wsPath(w, ""), nil, bearer(tk.raw)).ok(t, 200)
	keys(t, m, "name", "slug", "owner", "description", "visibility", "require_review", "schema_revision", "index_revision", "build_id", "web_url", "access")
	eq(t, m["name"], w.name, "name")
	eq(t, m["slug"], w.slug, "slug")
	eq(t, m["owner"], w.owner.username, "owner")
	eq(t, m["description"], "", "description")
	eq(t, m["visibility"], "private", "visibility")
	eq(t, m["require_review"], false, "require_review")
	eq(t, m["schema_revision"], nil, "schema_revision")
	eq(t, m["index_revision"], nil, "index_revision")
	if s, _ := m["build_id"].(string); s == "" {
		t.Fatalf("build_id empty")
	}
	eq(t, m["web_url"], "/"+w.owner.username+"/"+w.slug, "web_url")
	eq(t, m["access"], map[string]any{"kind": "token", "scopes": []string{"read", "write"}, "groups": nil}, "access")

	body := c.submit(t, w, bearer(tk.raw), 201, "seed", upsert("index", "# Home\n", nil), upsert("schema", "# Schema\n", nil))
	m = c.do(t, "GET", wsPath(w, ""), nil, bearer(tk.raw)).ok(t, 200)
	eq(t, m["index_revision"], revisionID(t, body, "index"), "index_revision")
	eq(t, m["schema_revision"], revisionID(t, body, "schema"), "schema_revision")

	// Session member sees its role.
	sess := seedSession(t, w.owner, false)
	m = c.do(t, "GET", wsPath(w, ""), nil, cookie(sess)).ok(t, 200)
	eq(t, m["access"], map[string]any{"kind": "user", "role": "owner"}, "access (session)")

	// Group-scoped token: list in access; root pages (schema, index) hidden.
	gt := seedToken(t, tokOpt{workspace: w.id, scopes: []string{"read"}, groups: []string{"alpha"}})
	m = c.do(t, "GET", wsPath(w, ""), nil, bearer(gt.raw)).ok(t, 200)
	eq(t, m["access"], map[string]any{"kind": "token", "scopes": []string{"read"}, "groups": []string{"alpha"}}, "access (scoped)")
	eq(t, m["index_revision"], nil, "index_revision (scoped)")
	eq(t, m["schema_revision"], nil, "schema_revision (scoped)")
}

func TestWorkspaceUnknown(t *testing.T) {
	c := newClient(t)
	e := c.do(t, "GET", "/api/v1/w/"+uniq("nope"), nil, nil).apiErr(t, 404, "not_found", "Workspace not found")
	noDetails(t, e)
	c.do(t, "GET", "/api/v1/w/"+uniq("nope")+"/tree", nil, bearer("at_bogus")).apiErr(t, 404, "not_found", "Workspace not found")
}

func TestTree(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})

	m := c.do(t, "GET", wsPath(w, "/tree"), nil, bearer(tk.raw)).ok(t, 200)
	eq(t, m, map[string]any{"root": map[string]any{"pages": []any{}}, "groups": []any{}}, "empty tree")

	body := c.submit(t, w, bearer(tk.raw), 201, "seed",
		groupCreate("docs", "Docs"),
		upsert("index", "---\ntitle: Home\n---\nWelcome\n", nil),
		upsert("docs/intro", "# Intro\n", nil),
		upsert("docs/guides/setup", "Setup steps\n", nil),
	)
	m = c.do(t, "GET", wsPath(w, "/tree"), nil, bearer(tk.raw)).ok(t, 200)
	keys(t, m, "root", "groups")
	root := arr(t, obj(t, m["root"], "root")["pages"], "root.pages")
	if len(root) != 1 {
		t.Fatalf("root pages %v", root)
	}
	p := obj(t, root[0], "root page")
	keys(t, p, "path", "slug", "title", "is_index", "revision_id", "number", "updated_at")
	eq(t, p["path"], "index", "path")
	eq(t, p["slug"], "index", "slug")
	eq(t, p["title"], "Home", "title")
	eq(t, p["is_index"], true, "is_index")
	eq(t, p["revision_id"], revisionID(t, body, "index"), "revision_id")
	eq(t, p["number"], 1, "number")
	isISO(t, p["updated_at"], "updated_at")

	groups := arr(t, m["groups"], "groups")
	if len(groups) != 1 {
		t.Fatalf("groups %v", groups)
	}
	g := obj(t, groups[0], "group")
	keys(t, g, "slug", "name", "description", "pages")
	eq(t, g["slug"], "docs", "group slug")
	eq(t, g["name"], "Docs", "group name")
	eq(t, g["description"], "", "group description")
	gp := arr(t, g["pages"], "group pages")
	if len(gp) != 2 {
		t.Fatalf("group pages %v", gp)
	}
	// Ordered by path.
	eq(t, obj(t, gp[0], "p")["path"], "docs/guides/setup", "first page")
	eq(t, obj(t, gp[0], "p")["slug"], "setup", "nested slug")
	eq(t, obj(t, gp[0], "p")["title"], "Setup", "humanized title")
	eq(t, obj(t, gp[0], "p")["is_index"], false, "is_index")
	eq(t, obj(t, gp[1], "p")["path"], "docs/intro", "second page")
	eq(t, obj(t, gp[1], "p")["title"], "Intro", "h1 title")
}

func TestPages(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)

	v1 := "---\ntitle: Crop Zoning\n---\nFirst version\n"
	b1 := c.submit(t, w, h, 201, "create", groupCreate("concepts", "Concepts"), upsert("concepts/crop-zoning", v1, nil))
	r1 := revisionID(t, b1, "concepts/crop-zoning")
	v2 := "---\ntitle: Crop Zoning v2\n---\nSecond version\n"
	b2 := c.submit(t, w, h, 201, "update", upsert("concepts/crop-zoning", v2, r1))
	r2 := revisionID(t, b2, "concepts/crop-zoning")
	eq(t, obj(t, arr(t, b2["revisions"], "revisions")[0], "rev")["number"], 2, "update number")

	m := c.do(t, "GET", wsPath(w, "/pages/concepts/crop-zoning"), nil, h).ok(t, 200)
	keys(t, m, "path", "title", "revision_id", "number", "is_head", "content", "created_at", "updated_at")
	eq(t, m["path"], "concepts/crop-zoning", "path")
	eq(t, m["title"], "Crop Zoning v2", "title")
	eq(t, m["revision_id"], r2, "revision_id")
	eq(t, m["number"], 2, "number")
	eq(t, m["is_head"], true, "is_head")
	eq(t, m["content"], v2, "content")
	isISO(t, m["created_at"], "created_at")
	isISO(t, m["updated_at"], "updated_at")

	for _, q := range []string{"1", r1} {
		m = c.do(t, "GET", wsPath(w, "/pages/concepts/crop-zoning?revision="+q), nil, h).ok(t, 200)
		eq(t, m["revision_id"], r1, "old revision_id")
		eq(t, m["number"], 1, "old number")
		eq(t, m["is_head"], false, "old is_head")
		eq(t, m["content"], v1, "old content")
		eq(t, m["title"], "Crop Zoning", "old title")
	}
	c.do(t, "GET", wsPath(w, "/pages/concepts/crop-zoning?revision=abc"), nil, h).apiErr(t, 400, "invalid", "revision must be a revision id or number")
	c.do(t, "GET", wsPath(w, "/pages/concepts/crop-zoning?revision=99"), nil, h).apiErr(t, 404, "not_found", "Revision not found")
	c.do(t, "GET", wsPath(w, "/pages/concepts/crop-zoning?revision=00000000-0000-0000-0000-000000000000"), nil, h).apiErr(t, 404, "not_found", "Revision not found")

	// History: /history suffix and ?history=1.
	for _, p := range []string{"/pages/concepts/crop-zoning/history", "/pages/concepts/crop-zoning?history=1"} {
		m = c.do(t, "GET", wsPath(w, p), nil, h).ok(t, 200)
		keys(t, m, "path", "revisions")
		eq(t, m["path"], "concepts/crop-zoning", "history path")
		revs := arr(t, m["revisions"], "revisions")
		if len(revs) != 2 {
			t.Fatalf("history %v", revs)
		}
		top := obj(t, revs[0], "rev")
		keys(t, top, "revision_id", "number", "path", "title", "deleted", "created_at", "changeset", "message")
		eq(t, top["revision_id"], r2, "newest first")
		eq(t, top["number"], 2, "number")
		eq(t, top["title"], "Crop Zoning v2", "title")
		eq(t, top["deleted"], false, "deleted")
		eq(t, top["changeset"], 2, "changeset")
		eq(t, top["message"], "update", "message")
		isISO(t, top["created_at"], "created_at")
		eq(t, obj(t, revs[1], "rev")["number"], 1, "oldest last")
	}

	e := c.do(t, "GET", wsPath(w, "/pages/nope"), nil, h).apiErr(t, 404, "not_found", "Page 'nope' not found")
	noDetails(t, e)
	c.do(t, "GET", wsPath(w, "/pages/concepts/nope/history"), nil, h).apiErr(t, 404, "not_found", "Page 'concepts/nope' not found")
}

func TestPageMoveDelete(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)

	b := c.submit(t, w, h, 201, "create", groupCreate("g", "G"), upsert("g/a", "# A\n", nil))
	r1 := revisionID(t, b, "g/a")
	b = c.submit(t, w, h, 201, "move", map[string]any{"op": "move", "path": "g/a", "new_path": "g/b", "base_revision": r1})
	r2 := revisionID(t, b, "g/b")
	eq(t, obj(t, arr(t, b["revisions"], "revisions")[0], "rev")["number"], 2, "move number")
	c.do(t, "GET", wsPath(w, "/pages/g/a"), nil, h).apiErr(t, 404, "not_found", "Page 'g/a' not found")
	m := c.do(t, "GET", wsPath(w, "/pages/g/b/history"), nil, h).ok(t, 200)
	revs := arr(t, m["revisions"], "revisions")
	eq(t, obj(t, revs[1], "r")["path"], "g/a", "history keeps old path")

	b = c.submit(t, w, h, 201, "delete", map[string]any{"op": "delete", "path": "g/b", "base_revision": r2})
	eq(t, obj(t, arr(t, b["revisions"], "revisions")[0], "rev")["number"], 3, "delete number")
	c.do(t, "GET", wsPath(w, "/pages/g/b"), nil, h).apiErr(t, 404, "not_found", "Page 'g/b' not found")

	// Group can be deleted once empty; non-empty is a 409.
	b = c.submit(t, w, h, 201, "page", upsert("g/c", "c\n", nil))
	e := c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "rm", "ops": []any{map[string]any{"op": "group.delete", "group": "g"}}}, h).apiErr(t, 409, "conflict", "1 operation(s) conflict with the current workspace state")
	eq(t, e["details"], []any{map[string]any{"seq": 0, "group": "g", "expected": "empty", "current": "1 pages", "reason": "group is not empty"}}, "details")
	c.submit(t, w, h, 201, "rm", map[string]any{"op": "delete", "path": "g/c", "base_revision": revisionID(t, b, "g/c")}, map[string]any{"op": "group.delete", "group": "g"})
	m = c.do(t, "GET", wsPath(w, "/tree"), nil, h).ok(t, 200)
	eq(t, m["groups"], []any{}, "groups after delete")
}

func TestSearch(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)
	c.submit(t, w, h, 201, "seed",
		upsert("paddy", "# Paddy fields\nRice yield <b>estimates</b> for the paddy season.\n", nil),
		upsert("other", "# Other\nNothing relevant.\n", nil),
	)

	m := c.do(t, "GET", wsPath(w, "/search?q="+url.QueryEscape("paddy")), nil, h).ok(t, 200)
	keys(t, m, "query", "results")
	eq(t, m["query"], "paddy", "query")
	res := arr(t, m["results"], "results")
	if len(res) != 1 {
		t.Fatalf("results %v", res)
	}
	hit := obj(t, res[0], "hit")
	keys(t, hit, "path", "title", "snippet", "rank")
	eq(t, hit["path"], "paddy", "path")
	eq(t, hit["title"], "Paddy fields", "title")
	snip, _ := hit["snippet"].(string)
	if !strings.Contains(snip, "<mark>") || strings.Contains(snip, "<b>") {
		t.Fatalf("snippet must highlight with <mark> and escape other HTML: %q", snip)
	}
	if _, ok := hit["rank"].(float64); !ok {
		t.Fatalf("rank not a number: %v", hit["rank"])
	}

	m = c.do(t, "GET", wsPath(w, "/search"), nil, h).ok(t, 200)
	eq(t, m, map[string]any{"query": "", "results": []any{}}, "empty query")
	m = c.do(t, "GET", wsPath(w, "/search?q=zzzunmatched"), nil, h).ok(t, 200)
	eq(t, m["results"], []any{}, "no hits")
}

func TestWorkspacesList(t *testing.T) {
	c := newClient(t)
	u := seedUser(t)
	a := seedWorkspace(t, wsOpt{public: true})
	b := seedWorkspace(t, wsOpt{review: true})
	addMember(t, a, u, "viewer")
	addMember(t, b, u, "admin")
	exec(t, `update workspaces set description = 'About B' where id = $1`, b.id)
	gone := seedWorkspace(t, wsOpt{})
	addMember(t, gone, u, "owner")
	exec(t, `update workspaces set deleted_at = now() where id = $1`, gone.id)

	item := func(w workspace, role any, vis string, review bool, desc string) map[string]any {
		return map[string]any{"name": w.name, "slug": w.slug, "owner": w.owner.username, "description": desc, "visibility": vis,
			"require_review": review, "role": role, "api_url": "/api/v1/w/" + w.slug, "web_url": "/" + w.owner.username + "/" + w.slug}
	}
	strip := func(m map[string]any) []any {
		list := arr(t, m["workspaces"], "workspaces")
		for _, it := range list {
			o := obj(t, it, "w")
			if s, _ := o["build_id"].(string); s == "" {
				t.Fatalf("build_id missing: %v", o)
			}
			delete(o, "build_id")
		}
		return list
	}
	want := []any{item(a, "viewer", "public", false, ""), item(b, "admin", "private", true, "About B")}
	if a.name > b.name {
		want[0], want[1] = want[1], want[0]
	}

	key := seedToken(t, tokOpt{user: u.id})
	eq(t, strip(c.do(t, "GET", "/api/v1/workspaces", nil, bearer(key.raw)).ok(t, 200)), want, "user key (by name, deleted hidden)")
	eq(t, strip(c.do(t, "GET", "/api/v1/workspaces", nil, cookie(seedSession(t, u, false))).ok(t, 200)), want, "session")

	wk := seedToken(t, tokOpt{workspace: b.id, scopes: []string{"read"}})
	eq(t, strip(c.do(t, "GET", "/api/v1/workspaces", nil, bearer(wk.raw)).ok(t, 200)), []any{item(b, nil, "private", true, "About B")}, "workspace key")

	c.do(t, "GET", "/api/v1/workspaces", nil, nil).apiErr(t, 401, "unauthorized", "Authentication required")
	c.do(t, "GET", "/api/v1/workspaces", nil, bearer("at_unknown")).apiErr(t, 401, "unauthorized", "Invalid key")
	wo := seedToken(t, tokOpt{workspace: b.id, scopes: []string{"write"}})
	c.do(t, "GET", "/api/v1/workspaces", nil, bearer(wo.raw)).apiErr(t, 403, "forbidden", "Key lacks 'read' scope")
	gk := seedToken(t, tokOpt{workspace: gone.id})
	c.do(t, "GET", "/api/v1/workspaces", nil, bearer(gk.raw)).apiErr(t, 404, "not_found", "Workspace not found")
}

// POST /api/v1/workspaces: agents create a missing workspace with a user-level key.
func TestCreateWorkspace(t *testing.T) {
	c := newClient(t)
	u := seedUser(t)
	key := seedToken(t, tokOpt{user: u.id})
	slug := uniq("new")
	body := map[string]any{"slug": slug, "name": "Agent made"}

	c.do(t, "POST", "/api/v1/workspaces", body, bearer(key.raw)).apiErr(t, 403, "forbidden", "Your account cannot create workspaces (missing workspace:create).")
	exec(t, `update users set can_create_workspace = true where id = $1`, u.id)
	m := c.do(t, "POST", "/api/v1/workspaces", body, bearer(key.raw)).ok(t, 201)
	eq(t, m["slug"], slug, "slug")
	eq(t, m["visibility"], "private", "visibility")
	eq(t, m["role"], "owner", "role")
	eq(t, m["api_url"], "/api/v1/w/"+slug, "api_url")
	c.do(t, "GET", "/api/v1/w/"+slug, nil, bearer(key.raw)).ok(t, 200)
	eq(t, scalar[int](t, `select count(*)::int from audit_events a join workspaces w on w.id = a.workspace_id where w.slug = $1`, slug), 2, "audit")

	c.do(t, "POST", "/api/v1/workspaces", body, bearer(key.raw)).apiErr(t, 409, "conflict", "This slug is already taken.")
	c.do(t, "POST", "/api/v1/workspaces", map[string]any{"slug": "review"}, bearer(key.raw)).apiErr(t, 400, "invalid", "This slug is reserved.")
	w := seedWorkspace(t, wsOpt{})
	wtk := seedToken(t, tokOpt{workspace: w.id})
	c.do(t, "POST", "/api/v1/workspaces", map[string]any{"slug": uniq("x")}, bearer(wtk.raw)).apiErr(t, 403, "forbidden", "Only a user-level key can create a workspace")
	c.do(t, "POST", "/api/v1/workspaces", body, nil).apiErr(t, 401, "unauthorized", "Authentication required")
}
