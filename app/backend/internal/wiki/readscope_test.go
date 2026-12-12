package wiki

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sort"
	"strings"
	"testing"

	"github.com/aetosky/atlas/be/internal/httpx"
)

type call struct {
	code int
	hdr  http.Header
	body []byte
}

func (c call) json(t *testing.T) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(c.body, &m); err != nil {
		t.Fatalf("%d %s", c.code, c.body)
	}
	return m
}

func serve(mux *http.ServeMux, req *http.Request) call {
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return call{rec.Code, rec.Header(), rec.Body.Bytes()}
}

func get(mux *http.ServeMux, token, url string) call {
	req := httptest.NewRequest("GET", url, nil)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("X-Forwarded-For", "10.0.0.9")
	return serve(mux, req)
}

func noLimits(t *testing.T) {
	t.Setenv("RATE_LIMIT_READ_PER_MIN", "0")
	t.Setenv("RATE_LIMIT_WRITE_PER_MIN", "0")
	httpx.ResetLimiters()
	t.Cleanup(httpx.ResetLimiters)
}

// Port of app/frontend/tests/engine/read-scope.test.ts: API reads honour a token's group restriction.
func TestReadScope(t *testing.T) {
	noLimits(t)
	f := setup(t, false)
	mux := http.NewServeMux()
	Register(mux, f.pool)
	f.mustSubmit(f.tokActor, "groups", groupCreate("alpha", "Alpha"), groupCreate("beta", "Beta"))
	f.mustSubmit(f.tokActor, "alpha page", upsert("alpha/one", "# One\n\nzebrafish alpha", nil))
	f.mustSubmit(f.tokActor, "beta page", upsert("beta/two", "# Two\n\nzebrafish beta", nil))
	f.mustSubmit(f.tokActor, "root page", upsert("index", "# Home\n\nzebrafish root", nil), upsert("schema", "# Schema", nil))
	all := f.tokenRaw
	_, alphaOnly := f.mkToken(nil, []string{"alpha"}, []string{"read", "write"})
	_, rootAlpha := f.mkToken(nil, []string{"", "alpha"}, []string{"read", "write"})
	base := "/api/v1/w/" + f.ws.Slug

	groupsOf := func(tok string) (slugs []string, root int) {
		m := get(mux, tok, base+"/tree").json(t)
		for _, g := range m["groups"].([]any) {
			slugs = append(slugs, g.(map[string]any)["slug"].(string))
		}
		sort.Strings(slugs)
		return slugs, len(m["root"].(map[string]any)["pages"].([]any))
	}
	if g, r := groupsOf(all); !reflect.DeepEqual(g, []string{"alpha", "beta"}) || r != 2 {
		t.Fatal(g, r)
	}
	if g, r := groupsOf(alphaOnly); !reflect.DeepEqual(g, []string{"alpha"}) || r != 0 {
		t.Fatal(g, r)
	}
	if g, r := groupsOf(rootAlpha); !reflect.DeepEqual(g, []string{"alpha"}) || r != 2 {
		t.Fatal(g, r)
	}

	for _, c := range []struct {
		tok, path string
		code      int
	}{{alphaOnly, "alpha/one", 200}, {alphaOnly, "beta/two", 404}, {alphaOnly, "index", 404}, {alphaOnly, "beta/two/history", 404},
		{rootAlpha, "index", 200}, {all, "beta/two", 200}, {all, "beta/two/history", 200}} {
		if got := get(mux, c.tok, base+"/pages/"+c.path).code; got != c.code {
			t.Errorf("%s: %d", c.path, got)
		}
	}

	if m := get(mux, alphaOnly, base).json(t); m["schema_revision"] != nil || m["index_revision"] != nil {
		t.Fatal(m)
	}
	if m := get(mux, all, base).json(t); m["schema_revision"] == nil || m["access"].(map[string]any)["groups"] != nil {
		t.Fatal(m)
	}

	search := func(tok string) (paths []string) {
		for _, h := range get(mux, tok, base+"/search?q=zebrafish").json(t)["results"].([]any) {
			paths = append(paths, h.(map[string]any)["path"].(string))
		}
		sort.Strings(paths)
		return
	}
	if s := search(all); !reflect.DeepEqual(s, []string{"alpha/one", "beta/two", "index"}) {
		t.Fatal(s)
	}
	if s := search(alphaOnly); !reflect.DeepEqual(s, []string{"alpha/one"}) {
		t.Fatal(s)
	}
	if s := search(rootAlpha); !reflect.DeepEqual(s, []string{"alpha/one", "index"}) {
		t.Fatal(s)
	}

	list := func(tok string) (nums []int) {
		for _, c := range get(mux, tok, base+"/changesets").json(t)["changesets"].([]any) {
			m := c.(map[string]any)
			if m["ops"].(float64) < 1 {
				t.Fatal("ops count", m)
			}
			nums = append(nums, int(m["number"].(float64)))
		}
		sort.Ints(nums)
		return
	}
	if l := list(all); !reflect.DeepEqual(l, []int{1, 2, 3, 4}) {
		t.Fatal(l)
	}
	if l := list(alphaOnly); !reflect.DeepEqual(l, []int{2}) {
		t.Fatal(l)
	}
	if l := list(rootAlpha); !reflect.DeepEqual(l, []int{2, 4}) {
		t.Fatal(l)
	}
	for n, code := range map[string]int{"2": 200, "3": 404, "1": 404} {
		if got := get(mux, alphaOnly, base+"/changesets/"+n).code; got != code {
			t.Errorf("changeset %s: %d", n, got)
		}
	}

	// Rate limit: 429 with Retry-After and X-RateLimit-* once the read budget is spent; per token.
	t.Setenv("RATE_LIMIT_READ_PER_MIN", "2")
	httpx.ResetLimiters()
	get(mux, all, base+"/tree")
	get(mux, all, base+"/tree")
	r := get(mux, all, base+"/tree")
	if r.code != 429 || r.hdr.Get("Retry-After") == "" || r.hdr.Get("X-RateLimit-Limit") != "2" || r.hdr.Get("X-RateLimit-Remaining") != "0" {
		t.Fatal(r.code, r.hdr)
	}
	if r.json(t)["error"].(map[string]any)["code"] != "rate_limited" || get(mux, alphaOnly, base+"/tree").code != 200 {
		t.Fatal("per-token budget")
	}
}

// HTTP behaviour of write routes, attachments and audit (mirrors the contract suite).
func TestRoutes(t *testing.T) {
	noLimits(t)
	t.Setenv("STORAGE_DIR", t.TempDir())
	f := setup(t, false)
	mux := http.NewServeMux()
	Register(mux, f.pool)
	base := "/api/v1/w/" + f.ws.Slug
	post := func(body string, hdr map[string]string) call {
		req := httptest.NewRequest("POST", base+"/changesets", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+f.tokenRaw)
		req.Header.Set("Content-Type", "application/json")
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		return serve(mux, req)
	}

	r := post(`{"message":"ingest","ops":[{"op":"group.create","group":"docs","name":"Docs"},{"op":"upsert","path":"docs/intro","content":"# Intro\n","base_revision":null}]}`, map[string]string{"Idempotency-Key": "k1"})
	m := r.json(t)
	if r.code != 201 || m["status"] != "published" || m["replayed"] != false || m["review_url"] != nil || m["changeset"].(map[string]any)["author"] != "token:"+f.token.Name {
		t.Fatal(r.code, string(r.body))
	}
	if again := post(`{"message":"other","ops":[{"op":"group.delete","group":"zz"}]}`, map[string]string{"Idempotency-Key": "k1"}); again.code != 200 || again.json(t)["replayed"] != true {
		t.Fatal(again.code, string(again.body))
	}
	for body, want := range map[string]string{
		`{not json`: `{"error":{"code":"invalid","message":"Body is not valid JSON"}}`,
		`{"message":"m","ops":[{"op":"upsert","path":"index","content":"v","base_revision":"00000000-0000-0000-0000-000000000000"}]}`: `{"error":{"code":"conflict","message":"1 operation(s) conflict with the current workspace state","details":[{"seq":0,"path":"index","expected":"00000000-0000-0000-0000-000000000000","current":null,"reason":"page does not exist"}]}}`,
		`{"ops":[{"op":"explode"}]}`: `{"error":{"code":"invalid","message":"Invalid changeset","details":[{"path":"message","message":"Invalid input: expected string, received undefined"},{"path":"ops.0.op","message":"Invalid discriminator value. Expected 'upsert' | 'delete' | 'move' | 'group.create' | 'group.rename' | 'group.delete'"}]}}`,
	} {
		if got := strings.TrimSpace(string(post(body, nil).body)); got != want {
			t.Errorf("%s:\n got %s\nwant %s", body, got, want)
		}
	}
	if c := post(`{}`, map[string]string{"Content-Type": "text/plain"}); c.code != 415 {
		t.Fatal(c.code)
	}

	d := get(mux, f.tokenRaw, base+"/changesets/1").json(t)
	file := d["files"].([]any)[0].(map[string]any)
	if file["summary"] != "Create group 'docs' (Docs)" || file["kind"] != "group" {
		t.Fatal(file)
	}

	// Pages: live, by revision number, history.
	p := get(mux, f.tokenRaw, base+"/pages/docs/intro").json(t)
	if p["title"] != "Intro" || p["is_head"] != true || p["number"].(float64) != 1 {
		t.Fatal(p)
	}
	if c := get(mux, f.tokenRaw, base+"/pages/docs/intro?revision=abc"); c.code != 400 {
		t.Fatal(c.code)
	}
	if h := get(mux, f.tokenRaw, base+"/pages/docs/intro/history").json(t); len(h["revisions"].([]any)) != 1 {
		t.Fatal(h)
	}

	// Attachments.
	upload := func(name string, data []byte) call {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, _ := mw.CreateFormFile("file", name)
		_, _ = fw.Write(data)
		_ = mw.Close()
		req := httptest.NewRequest("POST", base+"/attachments", &buf)
		req.Header.Set("Authorization", "Bearer "+f.tokenRaw)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		return serve(mux, req)
	}
	up := upload("notes.txt", []byte("hello\n"))
	a := up.json(t)
	if up.code != 201 || a["markdown"] != "[notes.txt](att:"+a["id"].(string)+")" || a["size"].(float64) != 6 {
		t.Fatal(up.code, string(up.body))
	}
	if again := upload("copy.txt", []byte("hello\n")); again.code != 200 || again.json(t)["filename"] != "notes.txt" {
		t.Fatal(string(again.body))
	}
	if bad := upload("run.exe", []byte("MZ")); bad.code != 415 || !strings.Contains(string(bad.body), `"allowed":["png","jpg","jpeg"`) {
		t.Fatal(string(bad.body))
	}
	raw := get(mux, f.tokenRaw, base+"/attachments/"+a["id"].(string)+"/raw")
	if raw.code != 200 || string(raw.body) != "hello\n" || raw.hdr.Get("Content-Type") != "text/plain; charset=utf-8" ||
		raw.hdr.Get("Content-Disposition") != `attachment; filename="notes.txt"; filename*=UTF-8''notes.txt` {
		t.Fatal(raw.code, raw.hdr)
	}
	req := httptest.NewRequest("GET", base+"/attachments/"+a["id"].(string)+"/raw", nil)
	req.Header.Set("Authorization", "Bearer "+f.tokenRaw)
	req.Header.Set("If-None-Match", raw.hdr.Get("ETag"))
	if c := serve(mux, req); c.code != 304 || len(c.body) != 0 {
		t.Fatal(c.code)
	}
	if c := get(mux, f.tokenRaw, base+"/attachments/not-a-uuid"); c.code != 404 {
		t.Fatal(c.code)
	}

	// Audit: newest first, filters, cursor, CSV export.
	ev := get(mux, f.tokenRaw, base+"/audit?limit=2").json(t)
	events := ev["events"].([]any)
	if len(events) != 2 || ev["next_before"] == nil || events[0].(map[string]any)["action"] != "attachment.upload" {
		t.Fatal(ev)
	}
	if c := get(mux, f.tokenRaw, base+"/audit?before=abc"); c.code != 400 {
		t.Fatal(c.code)
	}
	csv := get(mux, f.tokenRaw, base+"/audit?format=csv&action=page.")
	lines := strings.Split(strings.TrimSuffix(string(csv.body), "\r\n"), "\r\n")
	if len(lines) != 2 || !strings.Contains(lines[1], `,#1,`) || !strings.Contains(lines[1], `"{""path"":""docs/intro""`) {
		t.Fatal(lines)
	}
	if empty := get(mux, f.tokenRaw, base+"/audit?format=json&action=nothing"); string(empty.body) != "[]" {
		t.Fatal(string(empty.body))
	}
	_, scopedRaw := f.mkToken(nil, []string{"docs"}, []string{"read"})
	if c := get(mux, scopedRaw, base+"/audit"); c.code != 403 {
		t.Fatal(c.code)
	}

	// Workspaces list: workspace key sees its workspace with role null.
	wl := get(mux, f.tokenRaw, "/api/v1/workspaces").json(t)["workspaces"].([]any)[0].(map[string]any)
	if wl["slug"] != f.ws.Slug || wl["role"] != nil || wl["api_url"] != base {
		t.Fatal(wl)
	}
}
