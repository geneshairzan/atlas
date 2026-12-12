package wiki

import (
	"context"
	"fmt"
	"time"

	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/files"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// RestoreDays: soft-deleted workspaces can be restored for this many days, then they are purged.
const RestoreDays = 30

const day = 24 * time.Hour

func RestorableUntil(deletedAt time.Time) time.Time { return deletedAt.Add(RestoreDays * day) }

type DeletedWorkspace struct {
	ID              string    `json:"id"`
	Name            string    `json:"name"`
	Slug            string    `json:"slug"`
	Visibility      string    `json:"visibility"`
	DeletedAt       time.Time `json:"deletedAt"`
	RestorableUntil time.Time `json:"restorableUntil"`
	Restorable      bool      `json:"restorable"`
	Members         int       `json:"members"`
	Pages           int       `json:"pages"`
}

// ListDeletedWorkspaces returns soft-deleted workspaces, oldest deletion first.
func ListDeletedWorkspaces(ctx context.Context, db store.DB, now time.Time) ([]DeletedWorkspace, error) {
	type row struct {
		store.Workspace
		Members int `db:"members"`
		Pages   int `db:"pages"`
	}
	rows, err := store.All[row](ctx, db, `SELECT w.*,
		(select count(*)::int from members m where m.workspace_id = w.id) AS members,
		(select count(*)::int from pages pg where pg.workspace_id = w.id and pg.deleted_at is null) AS pages
		FROM workspaces w WHERE w.deleted_at IS NOT NULL ORDER BY w.deleted_at`)
	out := []DeletedWorkspace{}
	for _, r := range rows {
		until := RestorableUntil(*r.DeletedAt)
		out = append(out, DeletedWorkspace{r.ID, r.Name, r.Slug, r.Visibility, *r.DeletedAt, until, until.After(now), r.Members, r.Pages})
	}
	return out, err
}

// SoftDeleteWorkspace marks a workspace deleted (restorable for RestoreDays) and audits workspace.delete.
// Port of the settings delete action; the caller checks the owner role and the typed confirmation.
func SoftDeleteWorkspace(ctx context.Context, pool *pgxpool.Pool, workspaceID string, actor audit.Actor, meta httpx.Meta) error {
	deletedAt := time.Now().Truncate(time.Millisecond)
	return store.Tx(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE workspaces SET deleted_at = $1 WHERE id = $2`, deletedAt, workspaceID); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{WorkspaceID: &workspaceID, Actor: actor, Action: "workspace.delete", EntityType: "workspace", EntityID: &workspaceID,
			Before: map[string]any{"deletedAt": nil},
			After:  map[string]any{"deletedAt": httpx.ISO(deletedAt), "restorableUntil": httpx.ISO(RestorableUntil(deletedAt))}, Meta: meta})
	})
}

// RestoreWorkspace undoes a soft delete within RestoreDays when no other workspace uses the slug
// (directly or as a redirecting old slug). Errors: 404 not_found, 409 not_deleted | expired | slug_taken.
func RestoreWorkspace(ctx context.Context, pool *pgxpool.Pool, workspaceID string, actor audit.Actor, meta httpx.Meta, now time.Time) (*store.Workspace, error) {
	var restored *store.Workspace
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		ws, err := store.One[store.Workspace](ctx, tx, `SELECT * FROM workspaces WHERE id = $1 FOR UPDATE`, workspaceID)
		if err != nil {
			return err
		}
		if ws == nil {
			return httpx.E(404, "not_found", "Workspace not found")
		}
		if ws.DeletedAt == nil {
			return httpx.E(409, "not_deleted", "Workspace is not deleted")
		}
		if !RestorableUntil(*ws.DeletedAt).After(now) {
			return httpx.E(409, "expired", fmt.Sprintf("Restore window of %d days has passed", RestoreDays))
		}
		var taken bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM workspaces WHERE slug = $1 AND id <> $2)
			OR EXISTS (SELECT 1 FROM slug_history WHERE slug = $1 AND workspace_id <> $2)`, ws.Slug, ws.ID).Scan(&taken); err != nil {
			return err
		}
		if taken {
			return httpx.E(409, "slug_taken", "Slug '"+ws.Slug+"' is now used by another workspace")
		}
		if restored, err = store.One[store.Workspace](ctx, tx, `UPDATE workspaces SET deleted_at = NULL WHERE id = $1 RETURNING *`, ws.ID); err != nil {
			return err
		}
		return audit.Record(ctx, tx, audit.Event{WorkspaceID: &ws.ID, Actor: actor, Action: "workspace.restore", EntityType: "workspace", EntityID: &ws.ID,
			Before: map[string]any{"deletedAt": httpx.ISO(*ws.DeletedAt)}, After: map[string]any{"deletedAt": nil}, Meta: meta})
	})
	return restored, err
}

type PurgeResult struct {
	Slug         string `json:"slug"`
	Attachments  int    `json:"attachments"`
	BlobsDeleted int    `json:"blobsDeleted"`
}

// PurgeWorkspace hard deletes a soft-deleted workspace: all rows (cascade) and attachment files no other
// workspace shares. Audit rows stay; the purge is logged with workspace_id NULL so it stays readable platform-wide.
func PurgeWorkspace(ctx context.Context, pool *pgxpool.Pool, workspaceID string, actor audit.Actor, meta httpx.Meta) (*PurgeResult, error) {
	type att struct {
		SHA256  string `db:"sha256"`
		BlobKey string `db:"blob_key"`
	}
	var slug string
	var atts []att
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		ws, err := store.One[store.Workspace](ctx, tx, `SELECT * FROM workspaces WHERE id = $1 FOR UPDATE`, workspaceID)
		if err != nil {
			return err
		}
		if ws == nil {
			return httpx.E(404, "not_found", "Workspace not found")
		}
		if ws.DeletedAt == nil {
			return httpx.E(409, "not_deleted", "Only a deleted workspace can be purged")
		}
		if atts, err = store.All[att](ctx, tx, `SELECT sha256, blob_key FROM attachments WHERE workspace_id = $1`, ws.ID); err != nil {
			return err
		}
		var pages, members int
		if err := tx.QueryRow(ctx, `SELECT (select count(*)::int from pages where workspace_id = $1), (select count(*)::int from members where workspace_id = $1)`,
			ws.ID).Scan(&pages, &members); err != nil {
			return err
		}
		// pages before the workspace: pages.group_id must not block the groups cascade.
		if _, err := tx.Exec(ctx, `DELETE FROM pages WHERE workspace_id = $1`, ws.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM workspaces WHERE id = $1`, ws.ID); err != nil {
			return err
		}
		slug = ws.Slug
		return audit.Record(ctx, tx, audit.Event{Actor: actor, Action: "workspace.purge", EntityType: "workspace", EntityID: &ws.ID,
			Before: map[string]any{"slug": ws.Slug, "name": ws.Name, "visibility": ws.Visibility, "deletedAt": httpx.ISO(*ws.DeletedAt),
				"pages": pages, "members": members, "attachments": len(atts)}, Meta: meta})
	})
	if err != nil {
		return nil, err
	}

	// Files after commit: blobs are content addressed and may be shared with other workspaces.
	res := &PurgeResult{Slug: slug, Attachments: len(atts)}
	if len(atts) == 0 {
		return res, nil
	}
	shas := make([]string, len(atts))
	for i, a := range atts {
		shas[i] = a.SHA256
	}
	used, err := store.All[struct {
		SHA256 string `db:"sha256"`
	}](ctx, pool, `SELECT sha256 FROM attachments WHERE sha256 = ANY($1)`, shas)
	if err != nil {
		return nil, err
	}
	still := map[string]bool{}
	for _, u := range used {
		still[u.SHA256] = true
	}
	for _, a := range atts {
		if still[a.SHA256] {
			continue
		}
		still[a.SHA256] = true // delete each blob once
		if err := files.DeleteBlob(a.BlobKey); err != nil {
			return nil, err
		}
		res.BlobsDeleted++
	}
	return res, nil
}

type ExpiredWorkspace struct {
	ID        string    `db:"id"`
	Slug      string    `db:"slug"`
	DeletedAt time.Time `db:"deleted_at"`
}

// ExpiredDeletedWorkspaces are workspaces soft-deleted longer than RestoreDays ago.
func ExpiredDeletedWorkspaces(ctx context.Context, db store.DB, now time.Time) ([]ExpiredWorkspace, error) {
	return store.All[ExpiredWorkspace](ctx, db, `SELECT id, slug, deleted_at FROM workspaces WHERE deleted_at IS NOT NULL AND deleted_at < $1`, now.Add(-RestoreDays*day))
}
