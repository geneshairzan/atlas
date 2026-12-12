package wiki

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/files"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/aetosky/atlas/be/internal/testdb"
)

// Port of app/frontend/tests/engine/lifecycle.test.ts: restore, purge and the maintenance job.
func TestLifecycle(t *testing.T) {
	t.Setenv("STORAGE_DIR", t.TempDir())
	p := testdb.Open(t)
	userID := testdb.User(t, p, "life-"+testdb.Uniq()+"@example.test")
	user, _ := store.One[store.User](ctx, p, `SELECT * FROM users WHERE id = $1`, userID)
	sys := audit.System("system:test")
	mkWS := func(tag string, deletedDaysAgo int) *store.Workspace {
		id := testdb.Workspace(t, p, "life-"+tag+"-"+testdb.Uniq(), "private", false, userID)
		if deletedDaysAgo >= 0 {
			if _, err := p.Exec(ctx, `UPDATE workspaces SET deleted_at = now() - make_interval(days => $1) WHERE id = $2`, deletedDaysAgo, id); err != nil {
				t.Fatal(err)
			}
		}
		w, _ := store.One[store.Workspace](ctx, p, `SELECT * FROM workspaces WHERE id = $1`, id)
		return w
	}
	exists := func(id string) bool {
		var ok bool
		_ = p.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM workspaces WHERE id = $1)`, id).Scan(&ok)
		return ok
	}
	findDeleted := func(id string) *DeletedWorkspace {
		list, err := ListDeletedWorkspaces(ctx, p, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		for i := range list {
			if list[i].ID == id {
				return &list[i]
			}
		}
		return nil
	}

	t.Run("restore within the window and audit", func(t *testing.T) {
		ws := mkWS("restore", 3)
		if _, err := p.Exec(ctx, `INSERT INTO pages (workspace_id, slug, path, title) VALUES ($1, 'p', 'p', 'P')`, ws.ID); err != nil {
			t.Fatal(err)
		}
		if d := findDeleted(ws.ID); d == nil || !d.Restorable || d.Members != 1 || d.Pages != 1 {
			t.Fatal(d)
		}
		r, err := RestoreWorkspace(ctx, p, ws.ID, sys, httpx.Meta{}, time.Now())
		if err != nil || r.DeletedAt != nil {
			t.Fatal(r, err)
		}
		var n int
		_ = p.QueryRow(ctx, `SELECT count(*) FROM audit_events WHERE workspace_id = $1 AND action = 'workspace.restore'`, ws.ID).Scan(&n)
		if n != 1 {
			t.Fatal("no audit")
		}
	})

	t.Run("refuse after 30 days and for live workspaces", func(t *testing.T) {
		old := mkWS("expired", 31)
		_, err := RestoreWorkspace(ctx, p, old.ID, sys, httpx.Meta{}, time.Now())
		apiErr(t, err, 409, "expired")
		if d := findDeleted(old.ID); d.Restorable {
			t.Fatal("restorable")
		}
		live := mkWS("live", -1)
		_, err = RestoreWorkspace(ctx, p, live.ID, sys, httpx.Meta{}, time.Now())
		apiErr(t, err, 409, "not_deleted")
	})

	t.Run("soft delete then restore", func(t *testing.T) {
		ws := mkWS("soft", -1)
		if err := SoftDeleteWorkspace(ctx, p, ws.ID, access.UserActor(user), httpx.Meta{}); err != nil {
			t.Fatal(err)
		}
		if d := findDeleted(ws.ID); d == nil || !d.Restorable {
			t.Fatal(d)
		}
	})

	t.Run("purge hard deletes rows and unshared files, keeps a platform audit event", func(t *testing.T) {
		ws := mkWS("purge", -1)
		actor := access.UserActor(user)
		if _, err := SubmitChangeset(ctx, p, ws, actor, SubmitInput{Message: "g", Ops: []OpInput{groupCreate("docs", "Docs")}}, httpx.Meta{}, nil); err != nil {
			t.Fatal(err)
		}
		att, _, err := files.SaveAttachment(ctx, p, ws, actor, "note.txt", []byte("life unique "+testdb.Uniq()+"\n"), httpx.Meta{})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := SubmitChangeset(ctx, p, ws, actor, SubmitInput{Message: "p", Ops: []OpInput{upsert("docs/a", "# A\n\n[n](att:"+att.ID+")", nil)}}, httpx.Meta{}, nil); err != nil {
			t.Fatal(err)
		}
		file, _ := files.BlobPath(att.BlobKey)
		if _, err := os.Stat(file); err != nil {
			t.Fatal(err)
		}
		_, err = PurgeWorkspace(ctx, p, ws.ID, sys, httpx.Meta{})
		apiErr(t, err, 409, "not_deleted")
		_, _ = p.Exec(ctx, `UPDATE workspaces SET deleted_at = now() WHERE id = $1`, ws.ID)
		r, err := PurgeWorkspace(ctx, p, ws.ID, sys, httpx.Meta{})
		if err != nil || *r != (PurgeResult{ws.Slug, 1, 1}) {
			t.Fatal(r, err)
		}
		if exists(ws.ID) {
			t.Fatal("workspace still there")
		}
		if _, err := os.Stat(file); !os.IsNotExist(err) {
			t.Fatal("blob kept")
		}
		var wsNull bool
		var slug string
		if err := p.QueryRow(ctx, `SELECT workspace_id IS NULL, before->>'slug' FROM audit_events WHERE entity_id = $1 AND action = 'workspace.purge'`, ws.ID).Scan(&wsNull, &slug); err != nil || !wsNull || slug != ws.Slug {
			t.Fatal(wsNull, slug, err)
		}
	})

	t.Run("keeps blobs another workspace still uses", func(t *testing.T) {
		a, b := mkWS("share-a", -1), mkWS("share-b", -1)
		data := []byte("life shared " + testdb.Uniq() + "\n")
		att, _, err := files.SaveAttachment(ctx, p, a, sys, "s.txt", data, httpx.Meta{})
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := files.SaveAttachment(ctx, p, b, sys, "s.txt", data, httpx.Meta{}); err != nil {
			t.Fatal(err)
		}
		_, _ = p.Exec(ctx, `UPDATE workspaces SET deleted_at = now() WHERE id = $1`, a.ID)
		if r, err := PurgeWorkspace(ctx, p, a.ID, sys, httpx.Meta{}); err != nil || r.BlobsDeleted != 0 {
			t.Fatal(r, err)
		}
		if _, err := files.ReadBlob(att.BlobKey); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("maintenance: dry run lists, real run purges only past 30 days", func(t *testing.T) {
		old, recent := mkWS("maint-old", 40), mkWS("maint-new", 5)
		dry, err := PurgeExpiredWorkspaces(ctx, p, true, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		joined := strings.Join(dry.Lines, "\n")
		if !strings.Contains(joined, old.Slug) || strings.Contains(joined, recent.Slug) || !exists(old.ID) {
			t.Fatal(dry.Lines)
		}
		if _, err := PurgeExpiredWorkspaces(ctx, p, false, time.Now()); err != nil {
			t.Fatal(err)
		}
		if exists(old.ID) || !exists(recent.ID) {
			t.Fatal("wrong purge")
		}
	})

	t.Run("maintenance: unlinked attachments older than the cutoff, kept while an open changeset uses them", func(t *testing.T) {
		ws := mkWS("att", -1)
		testdb.Member(t, p, ws.ID, userID, "owner")
		keep, _, _ := files.SaveAttachment(ctx, p, ws, sys, "keep.txt", []byte("keep "+testdb.Uniq()), httpx.Meta{})
		drop, _, _ := files.SaveAttachment(ctx, p, ws, sys, "drop.txt", []byte("drop "+testdb.Uniq()), httpx.Meta{})
		_, _ = p.Exec(ctx, `UPDATE attachments SET created_at = now() - interval '10 days' WHERE workspace_id = $1`, ws.ID)
		_, _ = p.Exec(ctx, `UPDATE workspaces SET require_review = true WHERE id = $1`, ws.ID)
		ws.RequireReview = true
		tok, _ := store.One[store.APIToken](ctx, p, `INSERT INTO api_tokens (workspace_id, name, token_hash, prefix, scopes, created_by)
			VALUES ($1, 'k', $2, 'at_x', '{read,write}', $3) RETURNING *`, ws.ID, access.SHA256(testdb.Uniq()), userID)
		if _, err := SubmitChangeset(ctx, p, ws, access.TokenActor(tok), SubmitInput{Message: "p", Ops: []OpInput{upsert("x", "[k](att:"+keep.ID+")", nil)}}, httpx.Meta{}, nil); err != nil {
			t.Fatal(err)
		}
		rep, err := PurgeUnlinkedAttachments(ctx, p, 7, false, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		var left []string
		rows, _ := p.Query(ctx, `SELECT id::text FROM attachments WHERE workspace_id = $1`, ws.ID)
		for rows.Next() {
			var id string
			_ = rows.Scan(&id)
			left = append(left, id)
		}
		if len(left) != 1 || left[0] != keep.ID || !strings.Contains(strings.Join(rep.Lines, "\n"), "purged attachment "+drop.ID) {
			t.Fatal(left, rep.Lines)
		}
	})
}
