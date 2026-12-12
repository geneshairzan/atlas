package wiki

import (
	"sort"
	"strings"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

// FolderNode is a folder inside a group: a path prefix such as "technology/ai-skill"; landing "{prefix}/index".
type FolderNode struct {
	Slug    string        `json:"slug"`
	Prefix  string        `json:"prefix"`
	Title   string        `json:"title"`
	Index   *TreePage     `json:"index"`
	Pages   []TreePage    `json:"pages"`
	Folders []*FolderNode `json:"folders"`
}

// BuildFolders nests a group's flat page list by path prefix. pages must not include "{group}/index".
// Folders come first (sorted by title, locale order), then pages in the order given.
func BuildFolders(prefix string, pages []TreePage) *FolderNode {
	n := &FolderNode{Slug: prefix[strings.LastIndex(prefix, "/")+1:], Prefix: prefix, Pages: []TreePage{}, Folders: []*FolderNode{}}
	var order []string
	nested := map[string][]TreePage{}
	for _, p := range pages {
		rest := strings.Split(p.Path[min(len(prefix)+1, len(p.Path)):], "/")
		if len(rest) == 1 {
			if rest[0] == "index" {
				n.Index = &p
			} else {
				n.Pages = append(n.Pages, p)
			}
			continue
		}
		if _, ok := nested[rest[0]]; !ok {
			order = append(order, rest[0])
		}
		nested[rest[0]] = append(nested[rest[0]], p)
	}
	for _, s := range order {
		n.Folders = append(n.Folders, BuildFolders(prefix+"/"+s, nested[s]))
	}
	col := collate.New(language.Und)
	sort.SliceStable(n.Folders, func(i, j int) bool { return col.CompareString(n.Folders[i].Title, n.Folders[j].Title) < 0 })
	n.Title = humanizeEach(n.Slug)
	if n.Index != nil {
		n.Title = n.Index.Title
	}
	return n
}

// FindFolder returns the folder for prefix inside a group's folder tree, or nil.
func FindFolder(root *FolderNode, prefix string) *FolderNode {
	if root.Prefix == prefix {
		return root
	}
	for _, f := range root.Folders {
		if prefix == f.Prefix || strings.HasPrefix(prefix, f.Prefix+"/") {
			return FindFolder(f, prefix)
		}
	}
	return nil
}

// NavEntry is one item of FolderOrder.
type NavEntry struct {
	Path  string `json:"path"`
	Title string `json:"title"`
}

// FolderOrder is the reading order: subfolders (landing, then contents), then pages. Root landing excluded.
func FolderOrder(root *FolderNode) []NavEntry {
	out := []NavEntry{}
	var walk func(f *FolderNode)
	walk = func(f *FolderNode) {
		for _, sub := range f.Folders {
			out = append(out, NavEntry{sub.Prefix + "/index", sub.Title})
			walk(sub)
		}
		for _, p := range f.Pages {
			out = append(out, NavEntry{p.Path, p.Title})
		}
	}
	walk(root)
	return out
}

// FolderPrefixes lists every folder prefix under root (excluding root itself).
func FolderPrefixes(root *FolderNode) []string {
	out := []string{}
	for _, f := range root.Folders {
		out = append(out, f.Prefix)
		out = append(out, FolderPrefixes(f)...)
	}
	return out
}

// humanizeEach is the reader's humanizeSlug: every hyphen becomes a space (unlike HumanizeSlug).
func humanizeEach(slug string) string {
	s := jsTrim(strings.ReplaceAll(slug, "-", " "))
	if s == "" {
		return slug
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
