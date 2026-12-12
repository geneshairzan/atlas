package wiki

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Changeset struct {
	ID             string     `db:"id" json:"id"`
	WorkspaceID    string     `db:"workspace_id" json:"workspaceId"`
	Number         int        `db:"number" json:"number"`
	AuthorType     string     `db:"author_type" json:"authorType"`
	AuthorUserID   *string    `db:"author_user_id" json:"authorUserId"`
	AuthorTokenID  *string    `db:"author_token_id" json:"authorTokenId"`
	Message        string     `db:"message" json:"message"`
	Status         string     `db:"status" json:"status"`
	IdempotencyKey *string    `db:"idempotency_key" json:"idempotencyKey"`
	DecidedBy      *string    `db:"decided_by" json:"decidedBy"`
	DecidedAt      *time.Time `db:"decided_at" json:"decidedAt"`
	DecisionNote   *string    `db:"decision_note" json:"decisionNote"`
	CreatedAt      time.Time  `db:"created_at" json:"createdAt"`
}

type ChangesetOp struct {
	ID             string         `db:"id"`
	ChangesetID    string         `db:"changeset_id"`
	Seq            int            `db:"seq"`
	Op             string         `db:"op"`
	Path           *string        `db:"path"`
	NewPath        *string        `db:"new_path"`
	GroupSlug      *string        `db:"group_slug"`
	Content        *string        `db:"content"`
	BaseRevisionID *string        `db:"base_revision_id"`
	Meta           map[string]any `db:"meta"`
}

// AppliedRevision is one revision written by a changeset.
type AppliedRevision struct {
	Path       string `db:"path" json:"path"`
	RevisionID string `db:"revision_id" json:"revision_id"`
	Number     int    `db:"number" json:"number"`
}

type SubmitResult struct {
	Changeset Changeset
	Revisions []AppliedRevision // empty when pending
	Replayed  bool              // an existing changeset was returned for a repeated Idempotency-Key
}

// Conflict is one 409 detail: {seq, path|group, expected, current, reason}.
type Conflict struct {
	Seq      int     `json:"seq"`
	Path     *string `json:"path,omitempty"`
	Group    *string `json:"group,omitempty"`
	Expected *string `json:"expected"`
	Current  *string `json:"current"`
	Reason   string  `json:"reason"`
}

// ChangesetStatuses in enum order.
var ChangesetStatuses = []string{"pending", "applied", "rejected", "changes_requested"}

var errRollback = errors.New("rollback")

func groupOf(path string) *string {
	if p := ParsePagePath(path); p != nil {
		return p.Group
	}
	return nil
}

// opGroups lists the groups an op touches (nil = root).
func opGroups(op OpInput) []*string {
	switch op.Op {
	case "upsert", "delete":
		return []*string{groupOf(op.Path)}
	case "move":
		return []*string{groupOf(op.Path), groupOf(op.NewPath)}
	case "group.rename":
		if op.NewGroup != nil {
			return []*string{&op.Group, op.NewGroup}
		}
	}
	return []*string{&op.Group}
}

// staticCheck is path and slug validation that needs no database (400).
func staticCheck(ops []OpInput) error {
	seen := map[string]int{}
	claim := func(path string, seq int) error {
		if prev, ok := seen[path]; ok {
			return httpx.E(400, "invalid", fmt.Sprintf("Path '%s' is used by more than one operation (ops %d and %d)", path, prev, seq)).
				With(map[string]any{"seq": seq, "path": path})
		}
		seen[path] = seq
		return nil
	}
	checkPath := func(path string, seq int) error {
		d := map[string]any{"seq": seq, "path": path}
		if ParsePagePath(path) == nil {
			return httpx.E(400, "invalid_path", "Invalid page path '"+path+"'").With(d)
		}
		if IsSystemSegment(strings.Split(path, "/")[0]) {
			return httpx.E(400, "invalid_path", "Path '"+path+"' is reserved for workspace pages").With(d)
		}
		return nil
	}
	checkGroup := func(g string, seq int) error {
		d := map[string]any{"seq": seq, "group": g}
		if e := ValidatePathSegment(g); e != "" {
			return httpx.E(400, "invalid_group", "Invalid group slug '"+g+"': "+e).With(d)
		}
		if IsSystemSegment(g) {
			return httpx.E(400, "invalid_group", "Group slug '"+g+"' is reserved for workspace pages").With(d)
		}
		return nil
	}
	for seq, op := range ops {
		var err error
		switch op.Op {
		case "upsert", "delete", "move":
			if err = checkPath(op.Path, seq); err == nil {
				err = claim(op.Path, seq)
			}
			if err == nil && op.Op == "move" {
				if err = checkPath(op.NewPath, seq); err == nil {
					err = claim(op.NewPath, seq)
				}
			}
			if err == nil && op.Op == "upsert" {
				_, _, err = SplitFrontmatter(op.Content, op.Path)
			}
		default:
			if err = checkGroup(op.Group, seq); err == nil && op.Op == "group.rename" && op.NewGroup != nil {
				err = checkGroup(*op.NewGroup, seq)
			}
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// opMeta is the changeset_ops.meta for group ops (keys left out when not given, as JSON.stringify drops undefined).
func opMeta(op OpInput) any {
	switch op.Op {
	case "group.create":
		d := ""
		if op.Description != nil {
			d = *op.Description
		}
		return map[string]any{"name": *op.Name, "description": d}
	case "group.rename":
		m := map[string]any{}
		if op.Name != nil {
			m["name"] = *op.Name
		}
		if op.Description != nil {
			m["description"] = *op.Description
		}
		if op.NewGroup != nil {
			m["new_group"] = *op.NewGroup
		}
		return m
	}
	return nil
}

func metaStr(m map[string]any, k string) *string {
	if s, ok := m[k].(string); ok {
		return &s
	}
	return nil
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// RowToOp rebuilds an OpInput from a stored changeset_ops row.
func RowToOp(r ChangesetOp) OpInput {
	o := OpInput{Op: r.Op, Path: deref(r.Path), NewPath: deref(r.NewPath), BaseRevision: r.BaseRevisionID, Group: deref(r.GroupSlug)}
	switch r.Op {
	case "upsert":
		o.Content = deref(r.Content)
	case "group.create":
		o.Name, o.Description = metaStr(r.Meta, "name"), metaStr(r.Meta, "description")
		if o.Name == nil {
			o.Name = ptr(o.Group)
		}
		if o.Description == nil {
			o.Description = ptr("")
		}
	case "group.rename":
		o.Name, o.Description, o.NewGroup = metaStr(r.Meta, "name"), metaStr(r.Meta, "description"), metaStr(r.Meta, "new_group")
	}
	return o
}

// folderClash: pages and folders share URLs, so one path cannot be both. Returns a reason or "".
func folderClash(ctx context.Context, tx store.DB, workspaceID, path, except string) (string, error) {
	parts := strings.Split(path, "/")
	var ancestors []string
	for i := 2; i < len(parts); i++ {
		if a := strings.Join(parts[:i], "/"); a != except {
			ancestors = append(ancestors, a)
		}
	}
	var hit string
	if len(ancestors) > 0 {
		err := tx.QueryRow(ctx, `SELECT path FROM pages WHERE workspace_id = $1 AND path = ANY($2) AND deleted_at IS NULL LIMIT 1`, workspaceID, ancestors).Scan(&hit)
		if err == nil {
			return fmt.Sprintf("folder '%s' is already a page (move it to '%s/index' first)", hit, hit), nil
		} else if !noRows(err) {
			return "", err
		}
	}
	if len(parts) >= 2 && parts[len(parts)-1] != "index" {
		err := tx.QueryRow(ctx, `SELECT path FROM pages WHERE workspace_id = $1 AND path LIKE $2 AND ($3 = '' OR path <> $3) AND deleted_at IS NULL LIMIT 1`,
			workspaceID, path+"/%", except).Scan(&hit)
		if err == nil {
			return fmt.Sprintf("'%s' is already a folder (use '%s/index' for its landing page)", path, path), nil
		} else if !noRows(err) {
			return "", err
		}
	}
	return "", nil
}

// landingFallback: untitled "g/index" gets the group name, "g/f/index" the folder name, "index" the workspace name.
func landingFallback(path, slug string, groupName *string, wsName string) string {
	if slug != "index" {
		return ""
	}
	parts := strings.Split(path, "/")
	if len(parts) > 2 {
		s := strings.ReplaceAll(parts[len(parts)-2], "-", " ")
		return strings.ToUpper(s[:1]) + s[1:]
	}
	if groupName != nil {
		return *groupName
	}
	return wsName
}

func findLivePage(ctx context.Context, tx store.DB, workspaceID, path string) (*Page, error) {
	return store.One[Page](ctx, tx, `SELECT * FROM pages WHERE workspace_id = $1 AND path = $2 AND deleted_at IS NULL LIMIT 1`, workspaceID, path)
}

func findGroup(ctx context.Context, tx store.DB, workspaceID, slug string) (*Group, error) {
	return store.One[Group](ctx, tx, `SELECT * FROM groups WHERE workspace_id = $1 AND slug = $2 LIMIT 1`, workspaceID, slug)
}

func revisionContent(ctx context.Context, tx store.DB, id *string) (string, error) {
	if id == nil {
		return "", nil
	}
	var c string
	err := tx.QueryRow(ctx, `SELECT content FROM revisions WHERE id = $1`, *id).Scan(&c)
	if noRows(err) {
		return "", nil
	}
	return c, err
}

func nextRevisionNumber(ctx context.Context, tx store.DB, pageID string) (int, error) {
	var n int
	err := tx.QueryRow(ctx, `SELECT coalesce(max(number), 0)::int FROM revisions WHERE page_id = $1`, pageID).Scan(&n)
	return n + 1, err
}

func insertRevision(ctx context.Context, tx store.DB, pageID, changesetID string, number int, path, title, content string, deleted bool) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `INSERT INTO revisions (page_id, changeset_id, number, path, title, content, content_hash, deleted)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, pageID, changesetID, number, path, title, content, access.SHA256(content), deleted).Scan(&id)
	return id, err
}

func refRev(path string, revisionID *string) map[string]any {
	return map[string]any{"path": path, "revision_id": revisionID}
}

func groupJSON(g *Group) map[string]any {
	return map[string]any{"slug": g.Slug, "name": g.Name, "description": g.Description}
}

// runOps applies ops in order inside tx. Base-revision conflicts are collected into one 409;
// other problems (missing group for a page) are 400 at once.
func runOps(ctx context.Context, tx pgx.Tx, ws *store.Workspace, changesetID string, ops []OpInput, actor audit.Actor, meta httpx.Meta) ([]AppliedRevision, error) {
	conflicts := []Conflict{}
	out := []AppliedRevision{}
	var linked []string
	seenLink := map[string]bool{}
	now := time.Now().Truncate(time.Millisecond)
	rec := func(action, entityType, entityID string, before, after any) error {
		return audit.Record(ctx, tx, audit.Event{WorkspaceID: &ws.ID, Actor: actor, Action: action, EntityType: entityType,
			EntityID: &entityID, Before: before, After: after, ChangesetID: &changesetID, Meta: meta})
	}
	groupFor := func(seq int, slug *string) (*Group, error) {
		if slug == nil {
			return nil, nil
		}
		g, err := findGroup(ctx, tx, ws.ID, *slug)
		if err == nil && g == nil {
			err = httpx.E(400, "group_not_found", "Group '"+*slug+"' does not exist (create it with group.create first)").With(map[string]any{"seq": seq, "group": *slug})
		}
		return g, err
	}
	gname := func(g *Group) *string {
		if g == nil {
			return nil
		}
		return &g.Name
	}
	gid := func(g *Group) *string {
		if g == nil {
			return nil
		}
		return &g.ID
	}

	for seq, op := range ops {
		switch op.Op {
		case "upsert":
			parsed := ParsePagePath(op.Path)
			live, err := findLivePage(ctx, tx, ws.ID, op.Path)
			if err != nil {
				return nil, err
			}
			var current *string
			if live != nil {
				current = live.HeadRevisionID
			}
			if deref(op.BaseRevision) != deref(current) || (op.BaseRevision == nil) != (current == nil) {
				reason := "page changed since base revision"
				if op.BaseRevision == nil {
					reason = "page already exists"
				} else if current == nil {
					reason = "page does not exist"
				}
				conflicts = append(conflicts, Conflict{Seq: seq, Path: &op.Path, Expected: op.BaseRevision, Current: current, Reason: reason})
				continue
			}
			group, err := groupFor(seq, parsed.Group)
			if err != nil {
				return nil, err
			}
			if live == nil {
				clash, err := folderClash(ctx, tx, ws.ID, op.Path, "")
				if err != nil {
					return nil, err
				}
				if clash != "" {
					conflicts = append(conflicts, Conflict{Seq: seq, Path: &op.Path, Reason: clash})
					continue
				}
			}
			title, err := DeriveTitle(op.Content, parsed.Slug, landingFallback(op.Path, parsed.Slug, gname(group), ws.Name), op.Path)
			if err != nil {
				return nil, err
			}
			var pageID string
			number := 1
			if live == nil {
				if err := tx.QueryRow(ctx, `INSERT INTO pages (workspace_id, group_id, slug, path, title) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
					ws.ID, gid(group), parsed.Slug, op.Path, title).Scan(&pageID); err != nil {
					return nil, err
				}
			} else {
				pageID = live.ID
				if number, err = nextRevisionNumber(ctx, tx, pageID); err != nil {
					return nil, err
				}
			}
			revID, err := insertRevision(ctx, tx, pageID, changesetID, number, op.Path, title, op.Content, false)
			if err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `UPDATE pages SET head_revision_id = $1, title = $2, updated_at = $3 WHERE id = $4`, revID, title, now, pageID); err != nil {
				return nil, err
			}
			after := refRev(op.Path, &revID)
			after["number"], after["title"] = number, title
			action, before := "page.create", any(nil)
			if live != nil {
				action, before = "page.update", refRev(op.Path, current)
			}
			if err := rec(action, "page", pageID, before, after); err != nil {
				return nil, err
			}
			for _, id := range AttachmentRefs(op.Content) {
				if !seenLink[id] {
					seenLink[id] = true
					linked = append(linked, id)
				}
			}
			out = append(out, AppliedRevision{op.Path, revID, number})

		case "delete", "move":
			live, err := findLivePage(ctx, tx, ws.ID, op.Path)
			if err != nil {
				return nil, err
			}
			if live == nil || deref(live.HeadRevisionID) != deref(op.BaseRevision) {
				reason := "page does not exist"
				var current *string
				if live != nil {
					reason, current = "page changed since base revision", live.HeadRevisionID
				}
				conflicts = append(conflicts, Conflict{Seq: seq, Path: &op.Path, Expected: op.BaseRevision, Current: current, Reason: reason})
				continue
			}
			current := live.HeadRevisionID
			if op.Op == "delete" {
				content, err := revisionContent(ctx, tx, current)
				if err != nil {
					return nil, err
				}
				number, err := nextRevisionNumber(ctx, tx, live.ID)
				if err != nil {
					return nil, err
				}
				revID, err := insertRevision(ctx, tx, live.ID, changesetID, number, op.Path, live.Title, content, true)
				if err != nil {
					return nil, err
				}
				if _, err := tx.Exec(ctx, `UPDATE pages SET head_revision_id = $1, deleted_at = $2, updated_at = $2 WHERE id = $3`, revID, now, live.ID); err != nil {
					return nil, err
				}
				after := refRev(op.Path, &revID)
				after["number"], after["deleted"] = number, true
				if err := rec("page.delete", "page", live.ID, refRev(op.Path, current), after); err != nil {
					return nil, err
				}
				out = append(out, AppliedRevision{op.Path, revID, number})
				continue
			}
			target, err := findLivePage(ctx, tx, ws.ID, op.NewPath)
			if err != nil {
				return nil, err
			}
			if target != nil {
				conflicts = append(conflicts, Conflict{Seq: seq, Path: &op.NewPath, Current: target.HeadRevisionID, Reason: "target path already exists"})
				continue
			}
			parsed := ParsePagePath(op.NewPath)
			group, err := groupFor(seq, parsed.Group)
			if err != nil {
				return nil, err
			}
			clash, err := folderClash(ctx, tx, ws.ID, op.NewPath, op.Path)
			if err != nil {
				return nil, err
			}
			if clash != "" {
				conflicts = append(conflicts, Conflict{Seq: seq, Path: &op.NewPath, Reason: clash})
				continue
			}
			content, err := revisionContent(ctx, tx, current)
			if err != nil {
				return nil, err
			}
			title, err := DeriveTitle(content, parsed.Slug, landingFallback(op.NewPath, parsed.Slug, gname(group), ws.Name), op.NewPath)
			if err != nil {
				return nil, err
			}
			number, err := nextRevisionNumber(ctx, tx, live.ID)
			if err != nil {
				return nil, err
			}
			revID, err := insertRevision(ctx, tx, live.ID, changesetID, number, op.NewPath, title, content, false)
			if err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `UPDATE pages SET path = $1, slug = $2, group_id = $3, title = $4, head_revision_id = $5, updated_at = $6 WHERE id = $7`,
				op.NewPath, parsed.Slug, gid(group), title, revID, now, live.ID); err != nil {
				return nil, err
			}
			after := refRev(op.NewPath, &revID)
			after["number"] = number
			if err := rec("page.move", "page", live.ID, refRev(op.Path, current), after); err != nil {
				return nil, err
			}
			out = append(out, AppliedRevision{op.NewPath, revID, number})

		case "group.create":
			existing, err := findGroup(ctx, tx, ws.ID, op.Group)
			if err != nil {
				return nil, err
			}
			if existing != nil {
				conflicts = append(conflicts, Conflict{Seq: seq, Group: &op.Group, Current: &existing.ID, Reason: "group already exists"})
				continue
			}
			desc := deref(op.Description)
			g, err := store.One[Group](ctx, tx, `INSERT INTO groups (workspace_id, slug, name, description, position)
				VALUES ($1, $2, $3, $4, (SELECT coalesce(max(position), -1)::int + 1 FROM groups WHERE workspace_id = $1)) RETURNING *`,
				ws.ID, op.Group, *op.Name, desc)
			if err != nil {
				return nil, err
			}
			if err := rec("group.create", "group", g.ID, nil, groupJSON(g)); err != nil {
				return nil, err
			}

		case "group.rename":
			g, err := findGroup(ctx, tx, ws.ID, op.Group)
			if err != nil {
				return nil, err
			}
			if g == nil {
				conflicts = append(conflicts, Conflict{Seq: seq, Group: &op.Group, Expected: ptr("exists"), Reason: "group does not exist"})
				continue
			}
			if op.NewGroup != nil && *op.NewGroup != g.Slug {
				clash, err := findGroup(ctx, tx, ws.ID, *op.NewGroup)
				if err != nil {
					return nil, err
				}
				if clash != nil {
					conflicts = append(conflicts, Conflict{Seq: seq, Group: op.NewGroup, Current: &clash.ID, Reason: "target group already exists"})
					continue
				}
			}
			next := *g
			if op.NewGroup != nil {
				next.Slug = *op.NewGroup
			}
			if op.Name != nil {
				next.Name = *op.Name
			}
			if op.Description != nil {
				next.Description = *op.Description
			}
			if _, err := tx.Exec(ctx, `UPDATE groups SET slug = $1, name = $2, description = $3 WHERE id = $4`, next.Slug, next.Name, next.Description, g.ID); err != nil {
				return nil, err
			}
			if next.Slug != g.Slug {
				// Live pages follow the group. History keeps the old paths on old revisions.
				if _, err := tx.Exec(ctx, `UPDATE pages SET path = $1 || substr(path, $2::int), updated_at = $3 WHERE group_id = $4 AND deleted_at IS NULL`,
					next.Slug, len(g.Slug)+1, now, g.ID); err != nil {
					return nil, err
				}
			}
			if err := rec("group.rename", "group", g.ID, groupJSON(g), groupJSON(&next)); err != nil {
				return nil, err
			}

		case "group.delete":
			g, err := findGroup(ctx, tx, ws.ID, op.Group)
			if err != nil {
				return nil, err
			}
			if g == nil {
				conflicts = append(conflicts, Conflict{Seq: seq, Group: &op.Group, Expected: ptr("exists"), Reason: "group does not exist"})
				continue
			}
			var n int
			if err := tx.QueryRow(ctx, `SELECT count(*)::int FROM pages WHERE group_id = $1 AND deleted_at IS NULL`, g.ID).Scan(&n); err != nil {
				return nil, err
			}
			if n > 0 {
				conflicts = append(conflicts, Conflict{Seq: seq, Group: &op.Group, Expected: ptr("empty"), Current: ptr(fmt.Sprintf("%d pages", n)), Reason: "group is not empty"})
				continue
			}
			// Deleted pages keep their path text; detach them so the group row can go.
			if _, err := tx.Exec(ctx, `UPDATE pages SET group_id = NULL WHERE group_id = $1`, g.ID); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM groups WHERE id = $1`, g.ID); err != nil {
				return nil, err
			}
			if err := rec("group.delete", "group", g.ID, groupJSON(g), nil); err != nil {
				return nil, err
			}
		}
	}

	if len(conflicts) > 0 {
		return nil, httpx.E(409, "conflict", fmt.Sprintf("%d operation(s) conflict with the current workspace state", len(conflicts))).With(conflicts)
	}
	if len(linked) > 0 {
		if _, err := tx.Exec(ctx, `UPDATE attachments SET first_linked_at = $1 WHERE workspace_id = $2 AND id = ANY($3::uuid[]) AND first_linked_at IS NULL`,
			now, ws.ID, linked); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func lockWorkspace(ctx context.Context, tx pgx.Tx, workspaceID string) (*store.Workspace, error) {
	w, err := store.One[store.Workspace](ctx, tx, `SELECT * FROM workspaces WHERE id = $1 FOR UPDATE`, workspaceID)
	if err == nil && (w == nil || w.DeletedAt != nil) {
		err = httpx.E(404, "not_found", "Workspace not found")
	}
	return w, err
}

func revisionsOf(ctx context.Context, db store.DB, changesetID string) ([]AppliedRevision, error) {
	return store.All[AppliedRevision](ctx, db, `SELECT path, id AS revision_id, number FROM revisions WHERE changeset_id = $1 ORDER BY created_at`, changesetID)
}

// authorActor is the actor that wrote a changeset (page events applied on approval).
func authorActor(ctx context.Context, tx store.DB, cs *Changeset) (audit.Actor, error) {
	var id, label string
	if cs.AuthorType == "token" && cs.AuthorTokenID != nil {
		err := tx.QueryRow(ctx, `SELECT id, 'token:' || name FROM api_tokens WHERE id = $1`, *cs.AuthorTokenID).Scan(&id, &label)
		if err == nil {
			return audit.Actor{Type: "token", ID: &id, Label: label}, nil
		} else if !noRows(err) {
			return audit.Actor{}, err
		}
	}
	if cs.AuthorType == "user" && cs.AuthorUserID != nil {
		err := tx.QueryRow(ctx, `SELECT id, email FROM users WHERE id = $1`, *cs.AuthorUserID).Scan(&id, &label)
		if err == nil {
			return audit.Actor{Type: "user", ID: &id, Label: label}, nil
		} else if !noRows(err) {
			return audit.Actor{}, err
		}
	}
	return audit.System("deleted-author"), nil
}

// SubmitChangeset validates, then applies now or stores pending.
// Pending when the workspace requires review and the actor is a key. Human members with role >= admin
// apply immediately; others get 403. Errors: 400 invalid, 403 scope/group, 409 conflict.
// auth is optional (nil): pass the request's APIAuth to skip re-reading the key.
func SubmitChangeset(ctx context.Context, pool *pgxpool.Pool, ws *store.Workspace, actor audit.Actor, in SubmitInput, meta httpx.Meta, auth *access.APIAuth) (*SubmitResult, error) {
	return submitRaw(ctx, pool, ws, actor, toRaw(in), meta, auth)
}

func submitRaw(ctx context.Context, pool *pgxpool.Pool, ws *store.Workspace, actor audit.Actor, raw map[string]any, meta httpx.Meta, auth *access.APIAuth) (*SubmitResult, error) {
	in, err := parseSubmit(raw)
	if err != nil {
		return nil, err
	}
	if err := staticCheck(in.Ops); err != nil {
		return nil, err
	}

	var authorTokenID, authorUserID *string
	switch actor.Type {
	case "token":
		token := (*store.APIToken)(nil)
		if auth != nil && auth.Kind == "token" && actor.ID != nil && auth.Token.ID == *actor.ID {
			token = auth.Token
		} else if actor.ID != nil {
			if token, err = store.One[store.APIToken](ctx, pool, `SELECT * FROM api_tokens WHERE id = $1 LIMIT 1`, *actor.ID); err != nil {
				return nil, err
			}
		}
		if token == nil || token.RevokedAt != nil {
			return nil, httpx.E(401, "unauthorized", "Invalid token")
		}
		if !token.HasScope("write") {
			return nil, httpx.E(403, "forbidden", "Token lacks 'write' scope")
		}
		if token.WorkspaceID != nil {
			if *token.WorkspaceID != ws.ID {
				return nil, httpx.E(401, "unauthorized", "Invalid token")
			}
			if token.GroupScope != nil {
				for seq, op := range in.Ops {
					for _, g := range opGroups(op) {
						if !contains(token.GroupScope, deref(g)) {
							where := "the workspace root"
							if g != nil {
								where = "group '" + *g + "'"
							}
							return nil, httpx.E(403, "group_forbidden", "Token may not write to "+where).With(map[string]any{"seq": seq, "group": g})
						}
					}
				}
			}
		} else {
			if token.UserID == nil {
				return nil, httpx.E(401, "unauthorized", "Invalid token")
			}
			role := ""
			if auth != nil && auth.Kind == "token" && auth.Token.ID == token.ID {
				role = auth.Role
			} else if role, err = access.GetRole(ctx, pool, ws.ID, *token.UserID); err != nil {
				return nil, err
			}
			if !access.RoleAtLeast(role, "admin") {
				return nil, httpx.E(403, "forbidden", "Your role in this workspace cannot write with a key")
			}
		}
		authorTokenID = &token.ID
	case "user":
		role, err := access.GetRole(ctx, pool, ws.ID, deref(actor.ID))
		if err != nil {
			return nil, err
		}
		if !access.RoleAtLeast(role, "admin") {
			return nil, httpx.E(403, "forbidden", "Only workspace admins can write directly; agents write with an API token")
		}
		authorUserID = actor.ID
	}

	var res *SubmitResult
	err = store.Tx(ctx, pool, func(tx pgx.Tx) error {
		w, err := lockWorkspace(ctx, tx, ws.ID)
		if err != nil {
			return err
		}
		if in.IdempotencyKey != nil {
			existing, err := store.One[Changeset](ctx, tx, `SELECT * FROM changesets WHERE workspace_id = $1 AND idempotency_key = $2 LIMIT 1`, w.ID, *in.IdempotencyKey)
			if err != nil {
				return err
			}
			if existing != nil {
				revs, err := revisionsOf(ctx, tx, existing.ID)
				res = &SubmitResult{*existing, revs, true}
				return err
			}
		}
		pending := actor.Type == "token" && w.RequireReview
		status := "applied"
		if pending {
			status = "pending"
		}
		cs, err := store.One[Changeset](ctx, tx, `INSERT INTO changesets (workspace_id, number, author_type, author_user_id, author_token_id, message, status, idempotency_key)
			VALUES ($1, (SELECT coalesce(max(number), 0)::int + 1 FROM changesets WHERE workspace_id = $1), $2, $3, $4, $5, $6, $7) RETURNING *`,
			w.ID, actor.Type, authorUserID, authorTokenID, in.Message, status, in.IdempotencyKey)
		if err != nil {
			return err
		}
		for seq, op := range in.Ops {
			var path, newPath, group, content *string
			switch op.Op {
			case "upsert":
				path, content = &op.Path, &op.Content
			case "delete":
				path = &op.Path
			case "move":
				path, newPath = &op.Path, &op.NewPath
			default:
				group = &op.Group
			}
			var base *string
			if path != nil {
				base = op.BaseRevision
			}
			if _, err := tx.Exec(ctx, `INSERT INTO changeset_ops (changeset_id, seq, op, path, new_path, group_slug, content, base_revision_id, meta)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, cs.ID, seq, op.Op, path, newPath, group, content, base, opMeta(op)); err != nil {
				return err
			}
		}
		if err := audit.Record(ctx, tx, audit.Event{WorkspaceID: &w.ID, Actor: actor, Action: "changeset.create", EntityType: "changeset", EntityID: &cs.ID,
			After: map[string]any{"number": cs.Number, "message": in.Message, "status": cs.Status, "ops": len(in.Ops)}, ChangesetID: &cs.ID, Meta: meta}); err != nil {
			return err
		}
		if pending {
			// Dry run inside a savepoint: same validation as apply, then roll back.
			err := pgx.BeginFunc(ctx, tx, func(sp pgx.Tx) error {
				if _, err := runOps(ctx, sp, w, cs.ID, in.Ops, actor, meta); err != nil {
					return err
				}
				return errRollback
			})
			if err != nil && !errors.Is(err, errRollback) {
				return err
			}
			res = &SubmitResult{*cs, []AppliedRevision{}, false}
			return nil
		}
		revs, err := runOps(ctx, tx, w, cs.ID, in.Ops, actor, meta)
		if err != nil {
			return err
		}
		res = &SubmitResult{*cs, revs, false}
		return audit.Record(ctx, tx, audit.Event{WorkspaceID: &w.ID, Actor: actor, Action: "changeset.apply", EntityType: "changeset", EntityID: &cs.ID,
			After: map[string]any{"number": cs.Number, "revisions": len(revs)}, ChangesetID: &cs.ID, Meta: meta})
	})
	if err != nil {
		return nil, err
	}
	return res, nil
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

func loadForDecision(ctx context.Context, tx pgx.Tx, ws *store.Workspace, reviewer *store.User, changesetID string) (*store.Workspace, *Changeset, error) {
	role, err := access.GetRole(ctx, tx, ws.ID, reviewer.ID)
	if err != nil {
		return nil, nil, err
	}
	if !access.RoleAtLeast(role, "reviewer") {
		return nil, nil, httpx.E(403, "forbidden", "Reviewer role required")
	}
	w, err := lockWorkspace(ctx, tx, ws.ID)
	if err != nil {
		return nil, nil, err
	}
	if !access.IsUUID(changesetID) {
		return nil, nil, httpx.E(404, "not_found", "Changeset not found")
	}
	cs, err := store.One[Changeset](ctx, tx, `SELECT * FROM changesets WHERE id = $1 AND workspace_id = $2 FOR UPDATE`, changesetID, w.ID)
	if err != nil {
		return nil, nil, err
	}
	if cs == nil {
		return nil, nil, httpx.E(404, "not_found", "Changeset not found")
	}
	if cs.Status != "pending" {
		return nil, nil, httpx.E(409, "invalid_state", "Changeset is "+cs.Status+", not pending")
	}
	return w, cs, nil
}

func opsOf(ctx context.Context, db store.DB, changesetID string) ([]OpInput, error) {
	rows, err := store.All[ChangesetOp](ctx, db, `SELECT * FROM changeset_ops WHERE changeset_id = $1 ORDER BY seq`, changesetID)
	ops := make([]OpInput, len(rows))
	for i, r := range rows {
		ops[i] = RowToOp(r)
	}
	return ops, err
}

// ApproveChangeset needs role >= reviewer. It re-checks bases (409 stale), blocks self-approval unless
// the workspace allows it, and applies atomically.
func ApproveChangeset(ctx context.Context, pool *pgxpool.Pool, ws *store.Workspace, reviewer *store.User, changesetID string, meta httpx.Meta) (*Changeset, error) {
	var updated *Changeset
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		w, cs, err := loadForDecision(ctx, tx, ws, reviewer, changesetID)
		if err != nil {
			return err
		}
		if !w.AllowSelfApproval {
			self := cs.AuthorType == "user" && deref(cs.AuthorUserID) == reviewer.ID
			if cs.AuthorType == "token" && cs.AuthorTokenID != nil {
				// Workspace tokens belong to their creator; user-level keys belong to their owner.
				var owner *string
				err := tx.QueryRow(ctx, `SELECT coalesce(user_id, created_by) FROM api_tokens WHERE id = $1`, *cs.AuthorTokenID).Scan(&owner)
				if err != nil && !noRows(err) {
					return err
				}
				self = owner != nil && *owner == reviewer.ID
			}
			if self {
				return httpx.E(403, "self_approval", "You cannot approve a changeset written with your own token")
			}
		}
		ops, err := opsOf(ctx, tx, cs.ID)
		if err != nil {
			return err
		}
		author, err := authorActor(ctx, tx, cs)
		if err != nil {
			return err
		}
		revs, err := runOps(ctx, tx, w, cs.ID, ops, author, meta)
		var ae *httpx.Error
		if errors.As(err, &ae) && ae.Status == 409 {
			return httpx.E(409, "stale", "The workspace changed since this changeset was written. Reject it or ask the agent to rebase.").With(ae.Details)
		} else if err != nil {
			return err
		}
		if updated, err = store.One[Changeset](ctx, tx, `UPDATE changesets SET status = 'applied', decided_by = $1, decided_at = $2 WHERE id = $3 RETURNING *`,
			reviewer.ID, time.Now().Truncate(time.Millisecond), cs.ID); err != nil {
			return err
		}
		actor := access.UserActor(reviewer)
		if err := audit.Record(ctx, tx, audit.Event{WorkspaceID: &w.ID, Actor: actor, Action: "changeset.approve", EntityType: "changeset", EntityID: &cs.ID,
			Before: map[string]any{"status": "pending"}, After: map[string]any{"status": "applied"}, ChangesetID: &cs.ID, Meta: meta}); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{WorkspaceID: &w.ID, Actor: actor, Action: "changeset.apply", EntityType: "changeset", EntityID: &cs.ID,
			After: map[string]any{"number": cs.Number, "revisions": len(revs)}, ChangesetID: &cs.ID, Meta: meta})
	})
	return updated, err
}

func decide(ctx context.Context, pool *pgxpool.Pool, ws *store.Workspace, reviewer *store.User, changesetID, note, status string, meta httpx.Meta) (*Changeset, error) {
	reason := jsTrim(note)
	if reason == "" {
		return nil, httpx.E(400, "invalid", "A note is required")
	}
	if jsLen(reason) > 5000 {
		return nil, httpx.E(400, "invalid", "Note is too long (max 5000 characters)")
	}
	var updated *Changeset
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		w, cs, err := loadForDecision(ctx, tx, ws, reviewer, changesetID)
		if err != nil {
			return err
		}
		if updated, err = store.One[Changeset](ctx, tx, `UPDATE changesets SET status = $1, decided_by = $2, decided_at = $3, decision_note = $4 WHERE id = $5 RETURNING *`,
			status, reviewer.ID, time.Now().Truncate(time.Millisecond), reason, cs.ID); err != nil {
			return err
		}
		action := "changeset.request_changes"
		if status == "rejected" {
			action = "changeset.reject"
		}
		return audit.Record(ctx, tx, audit.Event{WorkspaceID: &w.ID, Actor: access.UserActor(reviewer), Action: action, EntityType: "changeset", EntityID: &cs.ID,
			Before: map[string]any{"status": "pending"}, After: map[string]any{"status": status, "note": reason}, ChangesetID: &cs.ID, Meta: meta})
	})
	return updated, err
}

// RejectChangeset needs role >= reviewer and a note.
func RejectChangeset(ctx context.Context, pool *pgxpool.Pool, ws *store.Workspace, reviewer *store.User, changesetID, note string, meta httpx.Meta) (*Changeset, error) {
	return decide(ctx, pool, ws, reviewer, changesetID, note, "rejected", meta)
}

// RequestChanges needs role >= reviewer and a note.
func RequestChanges(ctx context.Context, pool *pgxpool.Pool, ws *store.Workspace, reviewer *store.User, changesetID, note string, meta httpx.Meta) (*Changeset, error) {
	return decide(ctx, pool, ws, reviewer, changesetID, note, "changes_requested", meta)
}
