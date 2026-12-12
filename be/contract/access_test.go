package contract

import (
	"encoding/base64"
	"testing"
)

// Authentication and authorization on /api/v1/w/{slug}: 401 vs 404 rules, scopes,
// user-level keys, group-scoped keys, sessions and CSRF.

func TestAnonymousPublicVsPrivate(t *testing.T) {
	c := newClient(t)
	pub := seedWorkspace(t, wsOpt{public: true})
	priv := seedWorkspace(t, wsOpt{})
	tkPub := seedToken(t, tokOpt{workspace: pub.id})
	c.submit(t, pub, bearer(tkPub.raw), 201, "seed", upsert("index", "# Public home\n", nil))

	m := c.do(t, "GET", wsPath(pub, ""), nil, nil).ok(t, 200)
	eq(t, m["access"], map[string]any{"kind": "anonymous"}, "access")
	eq(t, m["visibility"], "public", "visibility")
	c.do(t, "GET", wsPath(pub, "/tree"), nil, nil).ok(t, 200)
	m = c.do(t, "GET", wsPath(pub, "/pages/index"), nil, nil).ok(t, 200)
	eq(t, m["content"], "# Public home\n", "content")
	c.do(t, "GET", wsPath(pub, "/search?q=home"), nil, nil).ok(t, 200)

	// Anonymous may read public pages, but changesets and audit need an identity.
	c.do(t, "GET", wsPath(pub, "/changesets"), nil, nil).apiErr(t, 401, "unauthorized", "Authentication required")
	c.do(t, "GET", wsPath(pub, "/changesets/1"), nil, nil).apiErr(t, 401, "unauthorized", "Authentication required")
	c.do(t, "GET", wsPath(pub, "/audit"), nil, nil).apiErr(t, 401, "unauthorized", "Authentication required")
	c.do(t, "POST", wsPath(pub, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("a", "a", nil)}}, nil).apiErr(t, 401, "unauthorized", "Authentication required")

	// Private: every route is 404 for anonymous, never 401.
	for _, p := range []string{"", "/tree", "/pages/index", "/search?q=x", "/changesets", "/changesets/1", "/audit", "/attachments/00000000-0000-0000-0000-000000000000"} {
		e := c.do(t, "GET", wsPath(priv, p), nil, nil).apiErr(t, 404, "not_found", "Workspace not found")
		noDetails(t, e)
	}
	c.do(t, "POST", wsPath(priv, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("a", "a", nil)}}, nil).apiErr(t, 404, "not_found", "Workspace not found")
}

func TestBadTokens(t *testing.T) {
	c := newClient(t)
	pub := seedWorkspace(t, wsOpt{public: true})
	priv := seedWorkspace(t, wsOpt{})
	other := seedWorkspace(t, wsOpt{})
	otherTok := seedToken(t, tokOpt{workspace: other.id})
	revokedPub := seedToken(t, tokOpt{workspace: pub.id, revoked: true})
	revokedPriv := seedToken(t, tokOpt{workspace: priv.id, revoked: true})

	// Unknown, revoked and foreign tokens: 404 on private (existence hidden), 401 on public.
	c.do(t, "GET", wsPath(priv, ""), nil, bearer("at_unknown")).apiErr(t, 404, "not_found", "Workspace not found")
	c.do(t, "GET", wsPath(priv, ""), nil, bearer(otherTok.raw)).apiErr(t, 404, "not_found", "Workspace not found")
	c.do(t, "GET", wsPath(priv, ""), nil, bearer(revokedPriv.raw)).apiErr(t, 404, "not_found", "Workspace not found")
	c.do(t, "GET", wsPath(pub, ""), nil, bearer("at_unknown")).apiErr(t, 401, "unauthorized", "Invalid token")
	c.do(t, "GET", wsPath(pub, ""), nil, bearer(otherTok.raw)).apiErr(t, 401, "unauthorized", "Invalid token")
	c.do(t, "GET", wsPath(pub, ""), nil, bearer(revokedPub.raw)).apiErr(t, 401, "unauthorized", "Invalid token")

	// A review project key is not a workspace key.
	p := seedProject(t)
	ptk := seedToken(t, tokOpt{project: p.id})
	c.do(t, "GET", wsPath(priv, ""), nil, bearer(ptk.raw)).apiErr(t, 404, "not_found", "Workspace not found")
	c.do(t, "GET", wsPath(pub, ""), nil, bearer(ptk.raw)).apiErr(t, 401, "unauthorized", "Invalid token")
}

func TestTokenScopes(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	ro := seedToken(t, tokOpt{workspace: w.id, scopes: []string{"read"}})
	wo := seedToken(t, tokOpt{workspace: w.id, scopes: []string{"write"}})

	c.do(t, "GET", wsPath(w, ""), nil, bearer(ro.raw)).ok(t, 200)
	e := c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("a", "a", nil)}}, bearer(ro.raw)).apiErr(t, 403, "forbidden", "Token lacks 'write' scope")
	noDetails(t, e)
	c.upload(t, wsPath(w, "/attachments"), "file", "a.txt", []byte("a"), bearer(ro.raw)).apiErr(t, 403, "forbidden", "Token lacks 'write' scope")

	// write does not imply read.
	c.do(t, "GET", wsPath(w, ""), nil, bearer(wo.raw)).apiErr(t, 403, "forbidden", "Token lacks 'read' scope")
	c.submit(t, w, bearer(wo.raw), 201, "write only", upsert("a", "a\n", nil))
}

func TestUserLevelKey(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	pub := seedWorkspace(t, wsOpt{public: true})
	admin := seedUser(t)
	viewer := seedUser(t)
	outsider := seedUser(t)
	addMember(t, w, admin, "admin")
	addMember(t, w, viewer, "viewer")
	adminKey := seedToken(t, tokOpt{user: admin.id})
	viewerKey := seedToken(t, tokOpt{user: viewer.id})
	outsiderKey := seedToken(t, tokOpt{user: outsider.id})

	m := c.do(t, "GET", wsPath(w, ""), nil, bearer(adminKey.raw)).ok(t, 200)
	eq(t, m["access"], map[string]any{"kind": "token", "scopes": []string{"read", "write"}, "groups": nil}, "access")
	m = c.submit(t, w, bearer(adminKey.raw), 201, "admin key", upsert("a", "a\n", nil))
	eq(t, obj(t, m["changeset"], "cs")["author"], "token:"+adminKey.name, "author")

	// Viewer can read with a key but not write.
	c.do(t, "GET", wsPath(w, "/pages/a"), nil, bearer(viewerKey.raw)).ok(t, 200)
	c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("b", "b", nil)}}, bearer(viewerKey.raw)).apiErr(t, 403, "forbidden", "Your role in this workspace cannot write with a key")

	// Non-member: hidden on private, 401 on public.
	c.do(t, "GET", wsPath(w, ""), nil, bearer(outsiderKey.raw)).apiErr(t, 404, "not_found", "Workspace not found")
	c.do(t, "GET", wsPath(pub, ""), nil, bearer(outsiderKey.raw)).apiErr(t, 401, "unauthorized", "This key does not have access to this workspace")

	// HTTP Basic with the key id as client id and the raw key as secret (MCP OAuth clients).
	basic := func(id, secret string) hdr {
		return hdr{"Authorization": "Basic " + base64.StdEncoding.EncodeToString([]byte(id+":"+secret))}
	}
	m = c.do(t, "GET", wsPath(w, ""), nil, basic(adminKey.id, adminKey.raw)).ok(t, 200)
	eq(t, obj(t, m["access"], "access")["kind"], "token", "basic access")
	c.do(t, "GET", wsPath(w, ""), nil, basic(adminKey.id, "wrong")).apiErr(t, 404, "not_found", "Workspace not found")
	c.do(t, "GET", wsPath(pub, ""), nil, basic(adminKey.id, "wrong")).apiErr(t, 401, "unauthorized", "Invalid client credentials")
	c.do(t, "GET", wsPath(pub, ""), nil, basic(outsiderKey.id, outsiderKey.raw)).apiErr(t, 401, "unauthorized", "This client does not have access to this workspace")
}

func TestSessionAccess(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	pub := seedWorkspace(t, wsOpt{public: true})
	viewer := seedUser(t)
	reviewer := seedUser(t)
	outsider := seedUser(t)
	addMember(t, w, viewer, "viewer")
	addMember(t, w, reviewer, "reviewer")
	o := c.origin()
	sv := cookie(seedSession(t, viewer, false)).with("Origin", o)
	sr := cookie(seedSession(t, reviewer, false)).with("Origin", o)
	so := cookie(seedSession(t, outsider, false)).with("Origin", o)
	expired := cookie(seedSession(t, w.owner, true)).with("Origin", o)

	m := c.do(t, "GET", wsPath(w, ""), nil, sv).ok(t, 200)
	eq(t, m["access"], map[string]any{"kind": "user", "role": "viewer"}, "viewer access")

	// Members below admin cannot write directly.
	c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("a", "a", nil)}}, sv).apiErr(t, 403, "forbidden", "Only workspace admins can write directly; agents write with an API token")
	c.upload(t, wsPath(w, "/attachments"), "file", "a.txt", []byte("a"), sr).apiErr(t, 403, "forbidden", "Only workspace admins can upload directly; agents upload with an API token")

	// Audit needs reviewer.
	c.do(t, "GET", wsPath(w, "/audit"), nil, sv).apiErr(t, 403, "forbidden", "Reviewer role required")
	c.do(t, "GET", wsPath(w, "/audit"), nil, sr).ok(t, 200)

	// Non-member: 404 on private; public reads as anonymous, writes are 403.
	c.do(t, "GET", wsPath(w, ""), nil, so).apiErr(t, 404, "not_found", "Workspace not found")
	m = c.do(t, "GET", wsPath(pub, ""), nil, so).ok(t, 200)
	eq(t, m["access"], map[string]any{"kind": "anonymous"}, "non-member on public")
	c.do(t, "POST", wsPath(pub, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("a", "a", nil)}}, so).apiErr(t, 403, "forbidden", "Not a member of this workspace")

	// Expired session is anonymous.
	c.do(t, "GET", wsPath(w, ""), nil, expired).apiErr(t, 404, "not_found", "Workspace not found")
}

func TestCSRF(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	sess := cookie(seedSession(t, w.owner, false))
	body := func(p string) map[string]any {
		return map[string]any{"message": "csrf", "ops": []any{upsert(p, "x\n", nil)}}
	}

	c.do(t, "POST", wsPath(w, "/changesets"), body("a"), sess).apiErr(t, 403, "csrf", "Missing Origin header")
	c.do(t, "POST", wsPath(w, "/changesets"), body("a"), sess.with("Origin", "http://evil.example")).apiErr(t, 403, "csrf", "Cross-origin request rejected")
	c.do(t, "POST", wsPath(w, "/changesets"), body("a"), sess.with("Origin", "not a url")).apiErr(t, 403, "csrf", "Invalid Origin header")
	c.upload(t, wsPath(w, "/attachments"), "file", "a.txt", []byte("a"), sess.with("Origin", "http://evil.example")).apiErr(t, 403, "csrf", "Cross-origin request rejected")
	// Referer is accepted when Origin is absent.
	c.submit(t, w, sess.with("Referer", c.origin()+"/somewhere"), 201, "referer", upsert("r", "r\n", nil))
	c.submit(t, w, sess.with("Origin", c.origin()), 201, "same origin", upsert("a", "a\n", nil))

	// Token requests are not subject to the Origin check.
	tk := seedToken(t, tokOpt{workspace: w.id})
	c.submit(t, w, bearer(tk.raw).with("Origin", "http://evil.example"), 201, "token", upsert("b", "b\n", nil))
}

// A group-scoped workspace key sees only its groups (reads and changesets) and writes only there.
func TestGroupScopedKey(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	full := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(full.raw)
	c.submit(t, w, h, 201, "groups", groupCreate("alpha", "Alpha"), groupCreate("beta", "Beta")) // 1: both groups
	c.submit(t, w, h, 201, "alpha page", upsert("alpha/one", "# One\nshared word\n", nil))       // 2: alpha
	c.submit(t, w, h, 201, "beta page", upsert("beta/two", "# Two\nshared word\n", nil))         // 3: beta
	c.submit(t, w, h, 201, "root page", upsert("index", "# Root\nshared word\n", nil))           // 4: root

	sk := seedToken(t, tokOpt{workspace: w.id, groups: []string{"alpha"}})
	s := bearer(sk.raw)

	m := c.do(t, "GET", wsPath(w, "/tree"), nil, s).ok(t, 200)
	eq(t, obj(t, m["root"], "root")["pages"], []any{}, "root hidden")
	groups := arr(t, m["groups"], "groups")
	if len(groups) != 1 || obj(t, groups[0], "g")["slug"] != "alpha" {
		t.Fatalf("groups %v", groups)
	}

	c.do(t, "GET", wsPath(w, "/pages/alpha/one"), nil, s).ok(t, 200)
	c.do(t, "GET", wsPath(w, "/pages/beta/two"), nil, s).apiErr(t, 404, "not_found", "Page 'beta/two' not found")
	c.do(t, "GET", wsPath(w, "/pages/index"), nil, s).apiErr(t, 404, "not_found", "Page 'index' not found")

	m = c.do(t, "GET", wsPath(w, "/search?q=shared"), nil, s).ok(t, 200)
	res := arr(t, m["results"], "results")
	if len(res) != 1 || obj(t, res[0], "hit")["path"] != "alpha/one" {
		t.Fatalf("scoped search %v", res)
	}

	m = c.do(t, "GET", wsPath(w, "/changesets"), nil, s).ok(t, 200)
	list := arr(t, m["changesets"], "changesets")
	if len(list) != 1 || obj(t, list[0], "cs")["number"] != float64(2) {
		t.Fatalf("scoped changesets %v", list)
	}
	c.do(t, "GET", wsPath(w, "/changesets/2"), nil, s).ok(t, 200)
	for _, n := range []string{"1", "3", "4"} {
		c.do(t, "GET", wsPath(w, "/changesets/"+n), nil, s).apiErr(t, 404, "not_found", "Changeset not found")
	}

	c.submit(t, w, s, 201, "in scope", upsert("alpha/three", "3\n", nil))
	e := c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("alpha/x", "x", nil), upsert("beta/x", "x", nil)}}, s).apiErr(t, 403, "group_forbidden", "Token may not write to group 'beta'")
	eq(t, e["details"], map[string]any{"seq": 1, "group": "beta"}, "details")
	e = c.do(t, "POST", wsPath(w, "/changesets"), map[string]any{"message": "x", "ops": []any{upsert("rootpage", "x", nil)}}, s).apiErr(t, 403, "group_forbidden", "Token may not write to the workspace root")
	eq(t, e["details"], map[string]any{"seq": 0, "group": nil}, "details")

	c.do(t, "GET", wsPath(w, "/audit"), nil, s).apiErr(t, 403, "forbidden", "Group-limited tokens cannot read the audit log")

	// "" in the scope means the root.
	rk := seedToken(t, tokOpt{workspace: w.id, groups: []string{""}})
	m = c.do(t, "GET", wsPath(w, "/tree"), nil, bearer(rk.raw)).ok(t, 200)
	eq(t, len(arr(t, obj(t, m["root"], "root")["pages"], "root pages")), 1, "root visible")
	eq(t, m["groups"], []any{}, "groups hidden")
	c.submit(t, w, bearer(rk.raw), 201, "root ok", upsert("root2", "r\n", nil))
}
