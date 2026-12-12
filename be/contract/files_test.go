package contract

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// Attachments (upload, metadata, raw) and the audit log.

var pngBytes = []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 'I', 'H', 'D', 'R'}

func TestAttachments(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id})
	h := bearer(tk.raw)
	data := []byte("hello " + randHex(8) + "\n")
	sha := sha256Hex(string(data))

	m := c.upload(t, wsPath(w, "/attachments"), "file", "notes.txt", data, h).ok(t, 201)
	keys(t, m, "id", "filename", "mime", "size", "sha256", "deduplicated", "url", "markdown")
	id := isUUID(t, m["id"], "id")
	eq(t, m["filename"], "notes.txt", "filename")
	eq(t, m["mime"], "text/plain", "mime")
	eq(t, m["size"], len(data), "size")
	eq(t, m["sha256"], sha, "sha256")
	eq(t, m["deduplicated"], false, "deduplicated")
	eq(t, m["url"], "/api/v1/w/"+w.slug+"/attachments/"+id+"/raw", "url")
	eq(t, m["markdown"], "[notes.txt](att:"+id+")", "markdown")

	// Same bytes again: existing attachment, 200.
	m = c.upload(t, wsPath(w, "/attachments"), "file", "copy.txt", data, h).ok(t, 200)
	eq(t, m["id"], id, "dedup id")
	eq(t, m["deduplicated"], true, "deduplicated")
	eq(t, m["filename"], "notes.txt", "dedup keeps first filename")

	m = c.do(t, "GET", wsPath(w, "/attachments/"+id), nil, h).ok(t, 200)
	keys(t, m, "id", "filename", "mime", "size", "sha256", "linked", "created_at", "url", "markdown")
	eq(t, m["linked"], false, "linked")
	isISO(t, m["created_at"], "created_at")
	eq(t, m["markdown"], "[notes.txt](att:"+id+")", "markdown")

	res := c.do(t, "GET", wsPath(w, "/attachments/"+id+"/raw"), nil, h)
	res.status(t, 200)
	if string(res.body) != string(data) {
		t.Fatalf("raw body %q", res.body)
	}
	for k, v := range map[string]string{
		"Content-Type":                 "text/plain; charset=utf-8",
		"Content-Disposition":          `attachment; filename="notes.txt"; filename*=UTF-8''notes.txt`,
		"X-Content-Type-Options":       "nosniff",
		"Content-Security-Policy":      "default-src 'none'; sandbox",
		"Cross-Origin-Resource-Policy": "same-origin",
		"Etag":                         `"` + sha + `"`,
		"Cache-Control":                "private, max-age=0, must-revalidate",
	} {
		if got := res.header.Get(k); got != v {
			t.Fatalf("%s = %q, want %q", k, got, v)
		}
	}
	res = c.do(t, "GET", wsPath(w, "/attachments/"+id+"/raw"), nil, h.with("If-None-Match", `"`+sha+`"`))
	res.status(t, 304)
	if len(res.body) != 0 {
		t.Fatalf("304 with body")
	}

	// Images are inline and embedded with ![...].
	m = c.upload(t, wsPath(w, "/attachments"), "file", "pic [1].png", pngBytes, h).ok(t, 201)
	pid := m["id"].(string)
	eq(t, m["mime"], "image/png", "png mime")
	eq(t, m["markdown"], "![pic 1.png](att:"+pid+")", "image markdown")
	res = c.do(t, "GET", wsPath(w, "/attachments/"+pid+"/raw"), nil, h)
	res.status(t, 200)
	eq(t, res.header.Get("Content-Type"), "image/png", "png content type")
	eq(t, res.header.Get("Content-Disposition"), `inline; filename="pic [1].png"; filename*=UTF-8''pic%20%5B1%5D.png`, "inline disposition")

	// Rejections.
	e := c.upload(t, wsPath(w, "/attachments"), "file", "run.exe", []byte("MZ"), h).apiErr(t, 415, "unsupported_type", "File type '.exe' is not allowed")
	if a := arr(t, e["details"].(map[string]any)["allowed"], "allowed"); len(a) == 0 {
		t.Fatalf("allowed list empty")
	}
	c.upload(t, wsPath(w, "/attachments"), "file", "fake.png", []byte("not a png"), h).apiErr(t, 415, "type_mismatch", "Rejected 'fake.png': not a PNG file")
	c.upload(t, wsPath(w, "/attachments"), "file", "empty.txt", nil, h).apiErr(t, 400, "invalid", "File is empty")
	c.upload(t, wsPath(w, "/attachments"), "", "", nil, h).apiErr(t, 400, "invalid", "Missing 'file' field")
	c.raw(t, "POST", wsPath(w, "/attachments"), strings.NewReader("{}"), "application/json", h).apiErr(t, 400, "invalid", "Expected multipart/form-data with a 'file' field")

	c.do(t, "GET", wsPath(w, "/attachments/not-a-uuid"), nil, h).apiErr(t, 404, "not_found", "Attachment not found")
	c.do(t, "GET", wsPath(w, "/attachments/00000000-0000-0000-0000-000000000000"), nil, h).apiErr(t, 404, "not_found", "Attachment not found")
	c.do(t, "GET", wsPath(w, "/attachments/00000000-0000-0000-0000-000000000000/raw"), nil, h).apiErr(t, 404, "not_found", "Attachment not found")

	// An attachment of another workspace is not found here.
	w2 := seedWorkspace(t, wsOpt{})
	tk2 := seedToken(t, tokOpt{workspace: w2.id})
	c.do(t, "GET", wsPath(w2, "/attachments/"+id), nil, bearer(tk2.raw)).apiErr(t, 404, "not_found", "Attachment not found")
}

// Anonymous readers of a public workspace see an attachment only once a live page links it.
func TestAttachmentPublicLinking(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{public: true})
	tk := seedToken(t, tokOpt{workspace: w.id})
	m := c.upload(t, wsPath(w, "/attachments"), "file", "doc.md", []byte("# Doc "+randHex(4)+"\n"), bearer(tk.raw)).ok(t, 201)
	id := m["id"].(string)

	c.do(t, "GET", wsPath(w, "/attachments/"+id), nil, nil).apiErr(t, 404, "not_found", "Attachment not found")
	c.do(t, "GET", wsPath(w, "/attachments/"+id+"/raw"), nil, nil).apiErr(t, 404, "not_found", "Attachment not found")

	c.submit(t, w, bearer(tk.raw), 201, "link", upsert("index", "See [doc](att:"+id+")\n", nil))
	m = c.do(t, "GET", wsPath(w, "/attachments/"+id), nil, nil).ok(t, 200)
	eq(t, m["linked"], true, "linked")
	res := c.do(t, "GET", wsPath(w, "/attachments/"+id+"/raw"), nil, nil)
	res.status(t, 200)
	eq(t, res.header.Get("Content-Type"), "text/markdown; charset=utf-8", "content type")
	eq(t, res.header.Get("Cache-Control"), "public, max-age=3600", "public cache")
}

func TestAudit(t *testing.T) {
	c := newClient(t)
	w := seedWorkspace(t, wsOpt{})
	tk := seedToken(t, tokOpt{workspace: w.id, scopes: []string{"read", "write"}})
	h := bearer(tk.raw).with("User-Agent", "contract-suite")
	c.submit(t, w, h, 201, "first", upsert("index", "# Home\n", nil))

	m := c.do(t, "GET", wsPath(w, "/audit"), nil, h).ok(t, 200)
	keys(t, m, "events", "next_before")
	eq(t, m["next_before"], nil, "next_before")
	events := arr(t, m["events"], "events")
	// Newest first: changeset.apply, page.create, changeset.create.
	var actions []any
	for _, ev := range events {
		actions = append(actions, obj(t, ev, "event")["action"])
	}
	eq(t, actions, []string{"changeset.apply", "page.create", "changeset.create"}, "actions")
	ev := obj(t, events[1], "event")
	keys(t, ev, "id", "ts", "actor_type", "actor", "action", "entity_type", "entity_id", "changeset_id", "changeset_number", "ip", "user_agent", "before", "after")
	if _, ok := ev["id"].(float64); !ok {
		t.Fatalf("id not a number: %v", ev["id"])
	}
	isISO(t, ev["ts"], "ts")
	eq(t, ev["actor_type"], "token", "actor_type")
	eq(t, ev["actor"], "token:"+tk.name, "actor")
	eq(t, ev["entity_type"], "page", "entity_type")
	isUUID(t, ev["entity_id"], "entity_id")
	isUUID(t, ev["changeset_id"], "changeset_id")
	eq(t, ev["changeset_number"], 1, "changeset_number")
	eq(t, ev["user_agent"], "contract-suite", "user_agent")
	eq(t, ev["before"], nil, "before")
	after := obj(t, ev["after"], "after")
	eq(t, after["path"], "index", "after.path")
	eq(t, after["title"], "Home", "after.title")
	eq(t, after["number"], 1, "after.number")

	// Filters and paging.
	m = c.do(t, "GET", wsPath(w, "/audit?action=page."), nil, h).ok(t, 200)
	eq(t, len(arr(t, m["events"], "events")), 1, "action prefix filter")
	m = c.do(t, "GET", wsPath(w, "/audit?limit=2"), nil, h).ok(t, 200)
	eq(t, len(arr(t, m["events"], "events")), 2, "limit")
	nb := m["next_before"]
	if _, ok := nb.(float64); !ok {
		t.Fatalf("next_before %v", nb)
	}
	m = c.do(t, "GET", wsPath(w, "/audit?before="+strconvF(nb)), nil, h).ok(t, 200)
	eq(t, obj(t, arr(t, m["events"], "e")[0], "e")["action"], "changeset.create", "before cursor")
	c.do(t, "GET", wsPath(w, "/audit?before=abc"), nil, h).apiErr(t, 400, "invalid", "before must be an integer id")
	c.do(t, "GET", wsPath(w, "/audit?format=xml"), nil, h).apiErr(t, 400, "invalid", "format must be json or csv")

	today := time.Now().UTC().Format("2006-01-02")
	res := c.do(t, "GET", wsPath(w, "/audit?format=csv"), nil, h)
	res.status(t, 200)
	eq(t, res.header.Get("Content-Type"), "text/csv; charset=utf-8", "csv type")
	eq(t, res.header.Get("Content-Disposition"), `attachment; filename="atlas-audit-`+w.slug+`-`+today+`.csv"`, "csv disposition")
	eq(t, res.header.Get("Cache-Control"), "no-store", "csv cache")
	eq(t, res.header.Get("X-Content-Type-Options"), "nosniff", "csv nosniff")
	lines := strings.Split(strings.TrimSuffix(string(res.body), "\r\n"), "\r\n")
	eq(t, lines[0], "id,ts_utc,actor_type,actor,action,entity_type,entity_id,changeset,ip,user_agent,before,after", "csv header")
	if len(lines) != 4 || !strings.Contains(lines[1], ",changeset.apply,") || !strings.Contains(lines[1], ",#1,") {
		t.Fatalf("csv rows %q", lines)
	}

	res = c.do(t, "GET", wsPath(w, "/audit?format=json&action=changeset."), nil, h)
	res.status(t, 200)
	eq(t, res.header.Get("Content-Type"), "application/json; charset=utf-8", "json export type")
	eq(t, res.header.Get("Content-Disposition"), `attachment; filename="atlas-audit-`+w.slug+`-`+today+`.json"`, "json disposition")
	var rows []map[string]any
	if err := json.Unmarshal(res.body, &rows); err != nil {
		t.Fatalf("json export: %s", res.body)
	}
	eq(t, len(rows), 2, "json export rows")
	eq(t, rows[0]["action"], "changeset.apply", "json export order")

	// Empty export is a valid empty array.
	res = c.do(t, "GET", wsPath(w, "/audit?format=json&action=nothing.matches"), nil, h)
	res.status(t, 200)
	eq(t, string(res.body), "[]", "empty export")
}

func strconvF(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
