package contract

import (
	"encoding/json"
	"strings"
	"testing"
)

// MCP: JSON-RPC 2.0 over POST at /mcp, /api/mcp and /api/v1/mcp. The transport takes no auth;
// each tool authenticates like the REST route it mirrors (Bearer key or session cookie).

var mcpPaths = []string{"/mcp", "/api/mcp", "/api/v1/mcp"}

var mcpTools = []string{"get_build_info", "list_workspaces", "get_workspace", "get_tree", "get_page", "search_pages", "submit_changeset", "submit_review", "get_review", "get_rfc", "list_reviews"}

func rpc(id any, method string, params any) map[string]any {
	m := map[string]any{"jsonrpc": "2.0", "method": method}
	if id != nil {
		m["id"] = id
	}
	if params != nil {
		m["params"] = params
	}
	return m
}

// callTool runs tools/call and returns (decoded text payload or raw text, isError).
func callTool(t *testing.T, c *client, path string, h hdr, name string, args map[string]any) (any, string, bool) {
	t.Helper()
	m := c.do(t, "POST", path, rpc(7, "tools/call", map[string]any{"name": name, "arguments": args}), h).ok(t, 200)
	eq(t, m["jsonrpc"], "2.0", "jsonrpc")
	eq(t, m["id"], 7, "id")
	res := obj(t, m["result"], "result")
	keys(t, res, "content", "isError")
	content := arr(t, res["content"], "content")
	if len(content) != 1 {
		t.Fatalf("content %v", content)
	}
	part := obj(t, content[0], "part")
	eq(t, part["type"], "text", "content type")
	text := part["text"].(string)
	isErr := res["isError"].(bool)
	if isErr {
		return nil, text, true
	}
	var v any
	if err := json.Unmarshal([]byte(text), &v); err != nil {
		t.Fatalf("tool text not JSON: %s", text)
	}
	return v, text, false
}

func TestMCPProtocol(t *testing.T) {
	c := newClient(t)
	for _, p := range mcpPaths {
		t.Run(strings.ReplaceAll(p, "/", "_"), func(t *testing.T) {
			m := c.do(t, "POST", p, rpc(1, "initialize", map[string]any{"protocolVersion": "2024-11-05", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "ct", "version": "1"}}), nil).ok(t, 200)
			keys(t, m, "jsonrpc", "id", "result")
			eq(t, m["id"], 1, "id")
			res := obj(t, m["result"], "result")
			eq(t, res["protocolVersion"], "2024-11-05", "protocolVersion")
			eq(t, res["capabilities"], map[string]any{"tools": map[string]any{}, "resources": map[string]any{}}, "capabilities")
			si := obj(t, res["serverInfo"], "serverInfo")
			eq(t, si["name"], "atlas", "serverInfo.name")
			build, _ := si["version"].(string)
			if build == "" {
				t.Fatalf("serverInfo.version empty")
			}

			// String ids are echoed as given.
			m = c.do(t, "POST", p, rpc("abc", "tools/list", nil), nil).ok(t, 200)
			eq(t, m["id"], "abc", "string id")
			var names []any
			for _, tl := range arr(t, obj(t, m["result"], "result")["tools"], "tools") {
				tool := obj(t, tl, "tool")
				keys(t, tool, "name", "description", "inputSchema")
				eq(t, obj(t, tool["inputSchema"], "inputSchema")["type"], "object", "inputSchema.type")
				names = append(names, tool["name"])
			}
			eq(t, names, mcpTools, "tool names")

			m = c.do(t, "POST", p, rpc(2, "ping", nil), nil).ok(t, 200)
			eq(t, m["result"], map[string]any{}, "ping")
			m = c.do(t, "POST", p, rpc(3, "resources/list", nil), nil).ok(t, 200)
			eq(t, m["result"], map[string]any{"resources": []any{}}, "resources/list")
			m = c.do(t, "POST", p, rpc(4, "resources/read", nil), nil).ok(t, 200)
			eq(t, m["error"], map[string]any{"code": -32601, "message": "Not implemented"}, "resources/read")
			m = c.do(t, "POST", p, rpc(5, "nope/what", nil), nil).ok(t, 200)
			eq(t, m, map[string]any{"jsonrpc": "2.0", "id": 5, "error": map[string]any{"code": -32601, "message": "Method not found: nope/what"}}, "unknown method")

			// Notifications get no body.
			res2 := c.do(t, "POST", p, rpc(nil, "notifications/initialized", nil), nil)
			res2.status(t, 204)
			c.do(t, "POST", p, rpc(nil, "tools/list", nil), nil).status(t, 204)

			// Batch: responses for requests only, in order.
			res3 := c.do(t, "POST", p, []any{rpc(10, "ping", nil), rpc(nil, "notifications/initialized", nil), rpc(11, "tools/list", nil)}, nil)
			res3.status(t, 200)
			var batch []map[string]any
			if err := json.Unmarshal(res3.body, &batch); err != nil || len(batch) != 2 {
				t.Fatalf("batch %s", res3.body)
			}
			eq(t, batch[0]["id"], 10, "batch[0].id")
			eq(t, batch[1]["id"], 11, "batch[1].id")
			c.do(t, "POST", p, []any{rpc(nil, "notifications/initialized", nil)}, nil).status(t, 204)

			// Parse error.
			res4 := c.raw(t, "POST", p, strings.NewReader("{oops"), "application/json", nil)
			res4.status(t, 400)
			eq(t, res4.json(t), map[string]any{"jsonrpc": "2.0", "id": nil, "error": map[string]any{"code": -32700, "message": "Parse error"}}, "parse error")

			// GET describes the server; DELETE ends a session; others are 405.
			m = c.do(t, "GET", p, nil, nil).ok(t, 200)
			eq(t, m, map[string]any{"name": "atlas-mcp", "version": build, "build_id": build}, "GET")
			c.do(t, "DELETE", p, nil, nil).status(t, 204)
			c.do(t, "PUT", p, nil, nil).status(t, 405)
		})
	}
}

func TestMCPTools(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)
	b := c.submit(t, w, h, 201, "seed", groupCreate("alpha", "Alpha"), groupCreate("beta", "Beta"),
		upsert("alpha/one", "# One\nfindme\n", nil), upsert("beta/two", "# Two\n", nil), upsert("index", "# Home\n", nil))

	for _, p := range mcpPaths {
		t.Run(strings.ReplaceAll(p, "/", "_"), func(t *testing.T) {
			v, _, isErr := callTool(t, c, p, h, "get_page", map[string]any{"slug": w.slug, "path": "alpha/one"})
			if isErr {
				t.Fatalf("get_page error")
			}
			pg := obj(t, v, "page")
			keys(t, pg, "path", "title", "revision_id", "number", "content", "updated_at")
			eq(t, pg["path"], "alpha/one", "path")
			eq(t, pg["title"], "One", "title")
			eq(t, pg["revision_id"], revisionID(t, b, "alpha/one"), "revision_id")
			eq(t, pg["number"], 1, "number")
			eq(t, pg["content"], "# One\nfindme\n", "content")
			isISO(t, pg["updated_at"], "updated_at")
		})
	}
	p := "/mcp"

	v, _, _ := callTool(t, c, p, nil, "get_build_info", map[string]any{})
	bi := obj(t, v, "build info")
	keys(t, bi, "build_id", "date", "changelog_url", "changelog_page")
	eq(t, bi["changelog_url"], "/api/changelog", "changelog_url")

	v, _, _ = callTool(t, c, p, h, "get_workspace", map[string]any{"slug": w.slug})
	ws := obj(t, v, "workspace")
	keys(t, ws, "name", "slug", "owner", "description", "visibility", "require_review", "schema_revision", "index_revision", "build_id", "web_url")
	eq(t, ws["index_revision"], revisionID(t, b, "index"), "index_revision")

	v, _, _ = callTool(t, c, p, h, "list_workspaces", map[string]any{})
	list := arr(t, obj(t, v, "lw")["workspaces"], "workspaces")
	if len(list) != 1 || obj(t, list[0], "w")["slug"] != w.slug {
		t.Fatalf("list_workspaces %v", list)
	}

	v, _, _ = callTool(t, c, p, h, "get_tree", map[string]any{"slug": w.slug})
	tree := obj(t, v, "tree")
	eq(t, obj(t, tree["root"], "root"), map[string]any{"index": map[string]any{"path": "index", "title": "Home"}, "pages": []any{}}, "tree root")
	gs := arr(t, tree["groups"], "groups")
	eq(t, len(gs), 2, "groups")
	g0 := obj(t, gs[0], "g")
	keys(t, g0, "slug", "name", "description", "index", "pages")
	eq(t, g0["pages"], []any{map[string]any{"path": "alpha/one", "title": "One"}}, "group pages")

	v, _, _ = callTool(t, c, p, h, "search_pages", map[string]any{"slug": w.slug, "q": "findme"})
	sr := obj(t, v, "search")
	eq(t, sr["query"], "findme", "query")
	eq(t, len(arr(t, sr["results"], "results")), 1, "results")

	// Errors surface as isError with the API message.
	_, text, isErr := callTool(t, c, p, h, "get_page", map[string]any{"slug": w.slug, "path": "missing"})
	if !isErr || text != "Page not found" {
		t.Fatalf("missing page: %v %q", isErr, text)
	}
	_, text, isErr = callTool(t, c, p, nil, "get_page", map[string]any{"slug": w.slug, "path": "index"})
	if !isErr || text != "Workspace not found" {
		t.Fatalf("anonymous private: %v %q", isErr, text)
	}
	_, text, isErr = callTool(t, c, p, nil, "no_such_tool", map[string]any{})
	if !isErr || text != "Unknown tool: no_such_tool" {
		t.Fatalf("unknown tool: %v %q", isErr, text)
	}
	// Group-scoped key: out-of-scope page is a 403 message here (REST answers 404).
	sk := seedToken(t, tokOpt{workspace: w.id, groups: []string{"alpha"}})
	_, text, isErr = callTool(t, c, p, bearer(sk.raw), "get_page", map[string]any{"slug": w.slug, "path": "beta/two"})
	if !isErr || text != "Token lacks access to this page" {
		t.Fatalf("scoped get_page: %v %q", isErr, text)
	}
	v, _, _ = callTool(t, c, p, bearer(sk.raw), "get_tree", map[string]any{"slug": w.slug})
	tree = obj(t, v, "tree")
	eq(t, tree["root"], map[string]any{"index": nil, "pages": []any{}}, "scoped root")
	eq(t, len(arr(t, tree["groups"], "groups")), 1, "scoped groups")

	// submit_changeset.
	v, _, isErr = callTool(t, c, p, h, "submit_changeset", map[string]any{"slug": w.slug, "message": "via mcp", "ops": []any{upsert("alpha/new", "# New\n", nil)}, "idempotency_key": "mcp-" + randHex(4)})
	if isErr {
		t.Fatalf("submit_changeset error")
	}
	sc := obj(t, v, "submit")
	keys(t, sc, "changeset_number", "status", "build_id", "revisions", "review_url")
	eq(t, sc["changeset_number"], 2, "changeset_number")
	eq(t, sc["status"], "applied", "status")
	eq(t, sc["review_url"], nil, "review_url")
	eq(t, len(arr(t, sc["revisions"], "revisions")), 1, "revisions")
	_, text, isErr = callTool(t, c, p, h, "submit_changeset", map[string]any{"slug": w.slug, "message": "stale", "ops": []any{upsert("index", "x", nil)}})
	if !isErr || text != "1 operation(s) conflict with the current workspace state" {
		t.Fatalf("stale submit: %v %q", isErr, text)
	}
}

func TestMCPReviewTools(t *testing.T) {
	c := newClient(t)
	pr := seedProject(t)
	ptk := seedToken(t, tokOpt{project: pr.id})
	h := bearer(ptk.raw)
	p := "/api/v1/mcp"

	v, _, isErr := callTool(t, c, p, h, "submit_review", map[string]any{"project": pr.slug, "task_id": "M-1", "content": "# MCP plan\n"})
	if isErr {
		t.Fatalf("submit_review error")
	}
	sr := obj(t, v, "submit_review")
	keys(t, sr, "id", "url", "task_id", "kind", "rfc_no", "rfc", "title", "status", "current_revision", "approved_revision", "approved_is_current", "updated_at", "open_comments", "decision", "comments", "revision_created")
	eq(t, sr["title"], "MCP plan", "title")
	eq(t, sr["revision_created"], true, "revision_created")

	v, _, _ = callTool(t, c, p, h, "get_review", map[string]any{"project": pr.slug, "task_id": "M-1"})
	gr := obj(t, v, "get_review")
	eq(t, gr["content"], "# MCP plan\n", "content")
	eq(t, gr["status"], "submitted", "status")
	eq(t, gr["url"], "/review/"+pr.slug+"/M-1", "url")

	callTool(t, c, p, h, "submit_review", map[string]any{"project": pr.slug, "task_id": "R-1", "kind": "rfc", "content": "# An RFC\n"})
	v, _, _ = callTool(t, c, p, h, "get_rfc", map[string]any{"project": pr.slug, "rfc_no": "RFC-0001"})
	eq(t, obj(t, v, "rfc")["task_id"], "R-1", "get_rfc")
	v, _, _ = callTool(t, c, p, h, "get_rfc", map[string]any{"project": pr.slug, "rfc_no": 1})
	eq(t, obj(t, v, "rfc")["task_id"], "R-1", "get_rfc numeric")
	v, _, _ = callTool(t, c, p, h, "list_reviews", map[string]any{"project": pr.slug, "kind": "task"})
	items := arr(t, obj(t, v, "list")["reviews"], "reviews")
	if len(items) != 1 {
		t.Fatalf("list_reviews %v", items)
	}
	keys(t, obj(t, items[0], "item"), reviewListKeys...)

	_, text, isErr := callTool(t, c, p, h, "get_review", map[string]any{"project": pr.slug, "task_id": "missing"})
	if !isErr || text != "Document not found" {
		t.Fatalf("missing review: %v %q", isErr, text)
	}
	_, text, isErr = callTool(t, c, p, nil, "get_review", map[string]any{"project": pr.slug, "task_id": "M-1"})
	if !isErr || text != "Authentication required" {
		t.Fatalf("anonymous review: %v %q", isErr, text)
	}
	_, text, isErr = callTool(t, c, p, h, "get_rfc", map[string]any{"project": pr.slug, "rfc_no": "x"})
	if !isErr || text != "rfc_no must be a positive integer" {
		t.Fatalf("bad rfc_no: %v %q", isErr, text)
	}
	w := seedWorkspace(t, wsOpt{})
	wtk := seedToken(t, tokOpt{workspace: w.id})
	_, text, isErr = callTool(t, c, p, bearer(wtk.raw), "submit_review", map[string]any{"project": pr.slug, "task_id": "W-1", "content": "x"})
	if !isErr || text != "Workspace tokens cannot access review" {
		t.Fatalf("workspace key review: %v %q", isErr, text)
	}
}
