package wiki

import (
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestDeriveTitle(t *testing.T) {
	for _, c := range []struct{ content, slug, want string }{
		{"---\ntitle: T\n---\n# H", "s", "T"},
		{"```\n# not\n```\n# Real", "s", "Real"},
		{"plain", "my-page", "My page"},
		{"# Title #\r\nbody", "s", "Title"},
		{"---\ntitle: \"Quoted: yes\"\ntags: [a, b]\n---\n# H", "s", "Quoted: yes"},
		{"---\ntitle: 'it''s'\n---\n", "s", "it's"},
		{"---\ntitle: 2024\n---\n# Num", "s", "Num"},
		{"---\ntitle: Foo # comment\nsources:\n  - a\n  - b\n---\n", "s", "Foo"},
		{"---\n---\n# Empty fm", "s", "Empty fm"},
	} {
		got, err := DeriveTitle(c.content, c.slug, "", "p")
		if err != nil || got != c.want {
			t.Errorf("%q: got %q, %v", c.content, got, err)
		}
	}
	if s, _ := DeriveTitle(strings.Repeat("x", 400), "s", "", ""); s != "S" {
		t.Fatal(s)
	}
}

func TestFrontmatterErrors(t *testing.T) {
	for _, c := range []struct {
		content, code string
		msgPrefix     string
	}{
		{"---\n: [\n---\n", "invalid_frontmatter", "Invalid frontmatter in 'a': "},
		{"---\ntitle: [unclosed\n---\nbody", "invalid_frontmatter", "Invalid frontmatter in 'a': "},
		{"---\n- just\n- a list\n---\nbody", "invalid_frontmatter", "Frontmatter must be a YAML mapping in 'a'"},
		{"---\njust text\n---\n", "invalid_frontmatter", "Frontmatter must be a YAML mapping in 'a'"},
		{"---\na: 1\na: 2\n---\n", "invalid_frontmatter", "Invalid frontmatter"},
		{"---\ntitle: \"open\n---\n", "invalid_frontmatter", "Invalid frontmatter"},
	} {
		_, _, err := SplitFrontmatter(c.content, "a")
		e := apiErr(t, err, 400, c.code)
		if !strings.HasPrefix(e.Message, c.msgPrefix) || !reflect.DeepEqual(e.Details, map[string]string{"path": "a"}) {
			t.Errorf("%q: %v %v", c.content, e.Message, e.Details)
		}
	}
	for _, ok := range []string{"---\ntags:\n- a\n- b\nupdated: 2024-01-01\n---\n", "---\n# only a comment\n---\n", "---\nnested:\n  key: value\n  list: [1, 2]\n---\n", "no frontmatter"} {
		if _, _, err := SplitFrontmatter(ok, "a"); err != nil {
			t.Errorf("%q: %v", ok, err)
		}
	}
}

func TestAttachmentRefs(t *testing.T) {
	id := "123e4567-e89b-42d3-a456-426614174000"
	if got := AttachmentRefs("[a](att:" + id + ") ![b](att:" + strings.ToUpper(id) + ")"); !reflect.DeepEqual(got, []string{id}) {
		t.Fatal(got)
	}
}

func TestSlug(t *testing.T) {
	if s := Slugify("  Héllo, Wörld!  ", 40); s != "hello-world" {
		t.Fatal(s)
	}
	if ValidateWorkspaceSlug("ab") == "" || ValidateWorkspaceSlug("a--b") == "" || ValidateWorkspaceSlug("api") == "" || ValidateWorkspaceSlug("my-ws") != "" {
		t.Fatal("workspace slug rules")
	}
	g := "g"
	for path, want := range map[string]*PagePath{
		"g/a/b/c/p":   {&g, "p"},
		"g/a/b/c/d/p": nil,
		"g/index/p":   nil,
		"g/a/index":   {&g, "index"},
		"page":        {nil, "page"},
		"A/b":         nil,
	} {
		if got := ParsePagePath(path); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: %+v", path, got)
		}
	}
	if !IsSystemSegment("Audit") {
		t.Fatal("system segment")
	}
}

// Port of app/frontend/tests/markdown/folders.test.ts.
func TestFolders(t *testing.T) {
	pg := func(path, title string) TreePage {
		parts := strings.Split(path, "/")
		if title == "" {
			title = parts[len(parts)-1]
		}
		return TreePage{ID: path, Path: path, Slug: parts[len(parts)-1], Title: title, UpdatedAt: time.Unix(0, 0)}
	}
	root := BuildFolders("t", []TreePage{pg("t/zeta", ""), pg("t/ai-skill/index", "AI Skill"), pg("t/ai-skill/content", ""), pg("t/ai-skill/sub/deep", ""), pg("t/alpha", "")})
	paths := func(ps []TreePage) (out []string) {
		for _, p := range ps {
			out = append(out, p.Path)
		}
		return
	}
	if !reflect.DeepEqual(paths(root.Pages), []string{"t/zeta", "t/alpha"}) || len(root.Folders) != 1 || root.Folders[0].Title != "AI Skill" {
		t.Fatal(root)
	}
	ai := root.Folders[0]
	if ai.Index.Path != "t/ai-skill/index" || !reflect.DeepEqual(paths(ai.Pages), []string{"t/ai-skill/content"}) {
		t.Fatal(ai)
	}
	if sub := ai.Folders[0]; sub.Prefix != "t/ai-skill/sub" || sub.Title != "Sub" || sub.Index != nil {
		t.Fatal(sub)
	}
	if FindFolder(root, "t/ai-skill/sub").Prefix != "t/ai-skill/sub" || FindFolder(root, "t/ai-skill/content") != nil || FindFolder(root, "t/ai") != nil {
		t.Fatal("FindFolder")
	}
	var order []string
	for _, e := range FolderOrder(root) {
		order = append(order, e.Path)
	}
	if !reflect.DeepEqual(order, []string{"t/ai-skill/index", "t/ai-skill/sub/index", "t/ai-skill/sub/deep", "t/ai-skill/content", "t/zeta", "t/alpha"}) {
		t.Fatal(order)
	}
	if !reflect.DeepEqual(FolderPrefixes(root), []string{"t/ai-skill", "t/ai-skill/sub"}) {
		t.Fatal(FolderPrefixes(root))
	}
	// Locale order, not byte order.
	r2 := BuildFolders("t", []TreePage{pg("t/b/x", ""), pg("t/a/index", "beta"), pg("t/b/index", "Alpha")})
	if r2.Folders[0].Title != "Alpha" {
		t.Fatal(r2.Folders[0].Title)
	}
}

func TestJSHelpers(t *testing.T) {
	if jsLen("a😀") != 3 || jsSlice("a😀b", 2) != "a\uFFFD" || jsTrim("\uFEFF x \u00a0") != "x" {
		t.Fatal("js string helpers")
	}
	if clampInt("abc", 20, 1, 50) != 20 || clampInt("0", 20, 1, 50) != 20 || clampInt("999", 20, 1, 50) != 50 || clampInt("-3", 20, 1, 50) != 1 {
		t.Fatal("clampInt")
	}
	if encodeURIComponent("pic [1].png") != "pic%20%5B1%5D.png" || encodeURIComponent("é") != "%C3%A9" {
		t.Fatal(encodeURIComponent("pic [1].png"))
	}
	if contentDisposition(true, `naïve "x".png`) != `inline; filename="na_ve _x_.png"; filename*=UTF-8''na%C3%AFve%20%22x%22.png` {
		t.Fatal(contentDisposition(true, `naïve "x".png`))
	}
}
