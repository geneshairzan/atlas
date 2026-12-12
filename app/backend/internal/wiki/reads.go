package wiki

import (
	"context"
	"strings"
	"time"

	"github.com/aetosky/atlas/be/internal/store"
)

type Page struct {
	ID             string     `db:"id" json:"id"`
	WorkspaceID    string     `db:"workspace_id" json:"workspaceId"`
	GroupID        *string    `db:"group_id" json:"groupId"`
	Slug           string     `db:"slug" json:"slug"`
	Path           string     `db:"path" json:"path"`
	Title          string     `db:"title" json:"title"`
	HeadRevisionID *string    `db:"head_revision_id" json:"headRevisionId"`
	DeletedAt      *time.Time `db:"deleted_at" json:"deletedAt"`
	CreatedAt      time.Time  `db:"created_at" json:"createdAt"`
	UpdatedAt      time.Time  `db:"updated_at" json:"updatedAt"`
}

type Revision struct {
	ID          string    `db:"id" json:"id"`
	PageID      string    `db:"page_id" json:"pageId"`
	ChangesetID string    `db:"changeset_id" json:"changesetId"`
	Number      int       `db:"number" json:"number"`
	Path        string    `db:"path" json:"path"`
	Title       string    `db:"title" json:"title"`
	Content     string    `db:"content" json:"content"`
	ContentHash string    `db:"content_hash" json:"contentHash"`
	Deleted     bool      `db:"deleted" json:"deleted"`
	CreatedAt   time.Time `db:"created_at" json:"createdAt"`
}

type Group struct {
	ID          string    `db:"id" json:"id"`
	WorkspaceID string    `db:"workspace_id" json:"workspaceId"`
	Slug        string    `db:"slug" json:"slug"`
	Name        string    `db:"name" json:"name"`
	Description string    `db:"description" json:"description"`
	Position    int       `db:"position" json:"position"`
	CreatedAt   time.Time `db:"created_at" json:"createdAt"`
}

// LivePage is a live page with its head revision.
type LivePage struct {
	Page     Page
	Revision Revision
}

// GetLivePage returns the live page at path with its head revision, or nil.
func GetLivePage(ctx context.Context, db store.DB, workspaceID, path string) (*LivePage, error) {
	p, err := store.One[Page](ctx, db, `SELECT p.* FROM pages p JOIN revisions r ON r.id = p.head_revision_id
		WHERE p.workspace_id = $1 AND p.path = $2 AND p.deleted_at IS NULL LIMIT 1`, workspaceID, path)
	if err != nil || p == nil {
		return nil, err
	}
	r, err := store.One[Revision](ctx, db, `SELECT * FROM revisions WHERE id = $1`, *p.HeadRevisionID)
	if err != nil || r == nil {
		return nil, err
	}
	return &LivePage{*p, *r}, nil
}

type TreePage struct {
	ID        string    `db:"id" json:"id"`
	Path      string    `db:"path" json:"path"`
	Slug      string    `db:"slug" json:"slug"`
	Title     string    `db:"title" json:"title"`
	GroupID   *string   `db:"group_id" json:"-"`
	UpdatedAt time.Time `db:"updated_at" json:"updatedAt"`
}

type TreeSection struct {
	Index *TreePage  `json:"index"`
	Pages []TreePage `json:"pages"`
}

type TreeGroup struct {
	ID          string `json:"id"`
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Description string `json:"description"`
	TreeSection
}

type WorkspaceTree struct {
	Root   TreeSection `json:"root"`
	Groups []TreeGroup `json:"groups"`
}

// GetWorkspaceTree returns live pages grouped for navigation; root and group "index" pages are the landings.
// Group pages are flat and include nested folder pages (see BuildFolders for the nested view).
func GetWorkspaceTree(ctx context.Context, db store.DB, workspaceID string) (*WorkspaceTree, error) {
	gs, err := store.All[Group](ctx, db, `SELECT * FROM groups WHERE workspace_id = $1 ORDER BY position, name`, workspaceID)
	if err != nil {
		return nil, err
	}
	ps, err := store.All[TreePage](ctx, db, `SELECT id, path, slug, title, group_id, updated_at FROM pages
		WHERE workspace_id = $1 AND deleted_at IS NULL ORDER BY title`, workspaceID)
	if err != nil {
		return nil, err
	}
	split := func(groupID *string, landing string) TreeSection {
		s := TreeSection{Pages: []TreePage{}}
		for _, p := range ps {
			if (groupID == nil) != (p.GroupID == nil) || (groupID != nil && *groupID != *p.GroupID) {
				continue
			}
			if p.Path == landing {
				if s.Index == nil {
					s.Index = &p
				}
			} else {
				s.Pages = append(s.Pages, p)
			}
		}
		return s
	}
	t := &WorkspaceTree{Root: split(nil, "index"), Groups: []TreeGroup{}}
	for _, g := range gs {
		t.Groups = append(t.Groups, TreeGroup{g.ID, g.Slug, g.Name, g.Description, split(&g.ID, g.Slug+"/index")})
	}
	return t, nil
}

type SearchHit struct {
	Path    string  `db:"path" json:"path"`
	Title   string  `db:"title" json:"title"`
	Snippet string  `db:"snippet" json:"snippet"`
	Rank    float32 `db:"rank" json:"rank"` // float4, so JSON prints like the Node number
}

var snippetEsc = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
var markRestore = strings.NewReplacer("&lt;mark&gt;", "<mark>", "&lt;/mark&gt;", "</mark>")

// SearchPages is full-text search over live pages' head revisions. Snippets are HTML-escaped with <mark> highlights.
func SearchPages(ctx context.Context, db store.DB, workspaceID, q string, limit int) ([]SearchHit, error) {
	query := jsTrim(q)
	if query == "" {
		return []SearchHit{}, nil
	}
	hits, err := store.All[SearchHit](ctx, db, `
    with q as (select websearch_to_tsquery('simple', $1) as tsq)
    select p.path, p.title,
      ts_headline('simple', r.content, q.tsq, 'StartSel=<mark>,StopSel=</mark>,MaxWords=30,MinWords=10,MaxFragments=2') as snippet,
      ts_rank(setweight(to_tsvector('simple', p.title), 'A') || to_tsvector('simple', r.content), q.tsq) as rank
    from pages p
    join revisions r on r.id = p.head_revision_id, q
    where p.workspace_id = $2 and p.deleted_at is null
      and (setweight(to_tsvector('simple', p.title), 'A') || to_tsvector('simple', r.content)) @@ q.tsq
    order by rank desc
    limit $3`, query, workspaceID, limit)
	for i := range hits {
		hits[i].Snippet = markRestore.Replace(snippetEsc.Replace(hits[i].Snippet))
	}
	return hits, err
}

// OwnerUsername is the canonical owner for URLs: the creator, else the first member with a username.
func OwnerUsername(ctx context.Context, db store.DB, workspaceID string, createdBy *string) (*string, error) {
	var u *string
	if createdBy != nil {
		if err := db.QueryRow(ctx, `SELECT username FROM users WHERE id = $1 LIMIT 1`, *createdBy).Scan(&u); err != nil && !noRows(err) {
			return nil, err
		}
		if u != nil && *u != "" {
			return u, nil
		}
	}
	u = nil
	if err := db.QueryRow(ctx, `SELECT u.username FROM members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = $1 LIMIT 1`, workspaceID).Scan(&u); err != nil && !noRows(err) {
		return nil, err
	}
	if u != nil && *u == "" {
		return nil, nil
	}
	return u, nil
}

// WorkspacePath is the web path: /{owner}/{slug}, or /w/{slug} without an owner.
func WorkspacePath(owner *string, slug string) string {
	if owner != nil {
		return "/" + *owner + "/" + slug
	}
	return "/w/" + slug
}
