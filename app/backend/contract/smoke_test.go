package contract

import "testing"

func TestHealth(t *testing.T) {
	c := newClient(t)
	res := c.do(t, "GET", "/api/health", nil, nil)
	res.status(t, 200)
	if res.json(t)["db"] != "connected" {
		t.Fatalf("db not connected: %s", res.body)
	}
}

func TestOpenAPI(t *testing.T) {
	c := newClient(t)
	res := c.do(t, "GET", "/api/v1/openapi.json", nil, nil)
	res.status(t, 200)
	res.isJSON(t)
	eq(t, res.header.Get("Cache-Control"), "public, max-age=300", "Cache-Control")
	m := res.json(t)
	eq(t, m["openapi"], "3.1.0", "openapi")
	eq(t, obj(t, m["info"], "info")["title"], "ATLAS API", "info.title")
	eq(t, m["servers"], []any{map[string]any{"url": "/api/v1"}}, "servers")
	paths := obj(t, m["paths"], "paths")
	for _, p := range []string{"/workspaces", "/w/{slug}", "/w/{slug}/tree", "/w/{slug}/pages/{path}", "/w/{slug}/pages/{path}/history", "/w/{slug}/search",
		"/w/{slug}/attachments", "/w/{slug}/attachments/{id}", "/w/{slug}/attachments/{id}/raw", "/w/{slug}/changesets", "/w/{slug}/changesets/{number}",
		"/w/{slug}/audit", "/review/projects", "/review/{project}/items", "/review/{project}/items/{task_id}", "/review/{project}/rfcs/{number}",
		"/w/{slug}/review/items", "/w/{slug}/review/items/{task_id}", "/w/{slug}/review/rfcs/{number}"} {
		if _, ok := paths[p]; !ok {
			t.Fatalf("openapi path %s missing", p)
		}
	}
	if _, ok := obj(t, obj(t, m["components"], "components")["schemas"], "schemas")["Error"]; !ok {
		t.Fatalf("Error schema missing")
	}
}

func TestChangelog(t *testing.T) {
	c := newClient(t)
	m := c.do(t, "GET", "/api/changelog", nil, nil).ok(t, 200)
	keys(t, m, "build_id", "date", "changelog_url", "changelog_page", "entries")
	eq(t, m["changelog_url"], "/api/changelog", "changelog_url")
	eq(t, m["changelog_page"], "/changelog", "changelog_page")
	entries := arr(t, m["entries"], "entries")
	if len(entries) == 0 {
		t.Fatalf("no entries")
	}
	top := obj(t, entries[0], "entry")
	eq(t, top["build_id"], m["build_id"], "newest entry is the current build")
	eq(t, top["date"], m["date"], "date")
	for _, e := range entries {
		en := obj(t, e, "entry")
		if _, ok := en["title"].(string); !ok {
			t.Fatalf("entry without title: %v", en)
		}
		arr(t, en["changes"], "changes")
	}
	// Build id is the same everywhere.
	h := c.do(t, "GET", "/api/health", nil, nil).json(t)
	eq(t, h["build_id"], m["build_id"], "health build_id")
	eq(t, h["status"], "ok", "health status")
}
