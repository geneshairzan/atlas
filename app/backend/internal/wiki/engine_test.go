package wiki

import (
	"sort"
	"strings"
	"testing"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
)

// Port of app/frontend/tests/engine/engine.test.ts.
func TestEngine(t *testing.T) {
	f := setup(t, false)

	t.Run("creates, updates, derives titles and audits", func(t *testing.T) {
		r := f.mustSubmit(f.tokActor, "create", upsert("alpha", "---\ntitle: Alpha Page\n---\nbody", nil))
		if r.Changeset.Status != "applied" || len(r.Revisions) != 1 {
			t.Fatalf("%+v", r)
		}
		p := f.live("alpha")
		if p.Title != "Alpha Page" || *p.HeadRevisionID != r.Revisions[0].RevisionID {
			t.Fatalf("%+v", p)
		}
		r2 := f.mustSubmit(f.tokActor, "update", upsert("alpha", "# Heading Title\ntext", &r.Revisions[0].RevisionID))
		if r2.Revisions[0].Number != 2 || f.live("alpha").Title != "Heading Title" {
			t.Fatalf("%+v", r2)
		}
		var actions []string
		rows, _ := f.pool.Query(ctx, `SELECT action FROM audit_events WHERE changeset_id = $1`, r2.Changeset.ID)
		for rows.Next() {
			var a string
			_ = rows.Scan(&a)
			actions = append(actions, a)
		}
		sort.Strings(actions)
		if strings.Join(actions, ",") != "changeset.apply,changeset.create,page.update" {
			t.Fatal(actions)
		}
	})

	t.Run("409 with details on base mismatch, writes nothing", func(t *testing.T) {
		before := f.live("alpha")
		_, err := f.submit(f.tokActor, "stale", upsert("beta", "new", nil), upsert("alpha", "x", ptr("00000000-0000-4000-8000-000000000000")))
		e := apiErr(t, err, 409, "conflict")
		if d := e.Details.([]Conflict); *d[0].Path != "alpha" || d[0].Seq != 1 {
			t.Fatal(d)
		}
		if f.live("beta") != nil || *f.live("alpha").HeadRevisionID != *before.HeadRevisionID {
			t.Fatal("not atomic")
		}
		_, err = f.submit(f.tokActor, "dup", upsert("alpha", "x", nil))
		apiErr(t, err, 409, "")
	})

	t.Run("validates paths and frontmatter", func(t *testing.T) {
		_, err := f.submit(f.tokActor, "bad", upsert("A/B/C", "x", nil))
		apiErr(t, err, 400, "")
		_, err = f.submit(f.tokActor, "bad", upsert("fm", "---\n: [\n---\n", nil))
		apiErr(t, err, 400, "invalid_frontmatter")
		_, err = f.submit(f.tokActor, "")
		e := apiErr(t, err, 400, "invalid")
		if is := e.Details.([]issue); len(is) != 2 || is[0].Path != "message" || is[1].Path != "ops" || is[1].Message != "Too small: expected array to have >=1 items" {
			t.Fatal(is)
		}
		_, err = f.submit(f.tokActor, "no group", upsert("nogroup/page", "x", nil))
		apiErr(t, err, 400, "group_not_found")
		_, err = f.submit(f.tokActor, "bad rev", upsert("x", "x", ptr("not-a-uuid")))
		if is := apiErr(t, err, 400, "invalid").Details.([]issue); is[0].Path != "ops.0.base_revision" || is[0].Message != "Invalid UUID" {
			t.Fatal(is)
		}
		_, err = f.submit(f.tokActor, "del", OpInput{Op: "delete", Path: "alpha"})
		if is := apiErr(t, err, 400, "invalid").Details.([]issue); is[0].Message != "Invalid input: expected string, received null" {
			t.Fatal(is)
		}
	})

	t.Run("groups, move, delete keep history", func(t *testing.T) {
		r := f.mustSubmit(f.tokActor, "group", groupCreate("notes", "Notes"), upsert("notes/one", "one", nil), upsert("notes/index", "landing", nil))
		one := f.live("notes/one")
		if one.GroupID == nil || f.live("notes/index").Title != "Notes" {
			t.Fatal("group / landing title")
		}
		mv := f.mustSubmit(f.tokActor, "move", OpInput{Op: "move", Path: "notes/one", NewPath: "moved", BaseRevision: &r.Revisions[0].RevisionID})
		moved := f.live("moved")
		if moved.ID != one.ID || moved.GroupID != nil || mv.Revisions[0].Number != 2 {
			t.Fatal("move")
		}
		f.mustSubmit(f.tokActor, "del", OpInput{Op: "delete", Path: "moved", BaseRevision: &mv.Revisions[0].RevisionID})
		if f.live("moved") != nil {
			t.Fatal("still live")
		}
		hist, _ := store.All[Revision](ctx, f.pool, `SELECT * FROM revisions WHERE page_id = $1 ORDER BY number`, one.ID)
		if len(hist) != 3 || !hist[2].Deleted {
			t.Fatal(hist)
		}

		idx := f.live("notes/index")
		_, err := f.submit(f.tokActor, "gd", OpInput{Op: "group.delete", Group: "notes"})
		apiErr(t, err, 409, "conflict")
		f.mustSubmit(f.tokActor, "gd2", OpInput{Op: "delete", Path: "notes/index", BaseRevision: idx.HeadRevisionID}, OpInput{Op: "group.delete", Group: "notes"})
		if g, _ := findGroup(ctx, f.pool, f.ws.ID, "notes"); g != nil {
			t.Fatal("group not deleted")
		}

		f.mustSubmit(f.tokActor, "g", groupCreate("old", "Old"), upsert("old/p", "p", nil))
		f.mustSubmit(f.tokActor, "rn", OpInput{Op: "group.rename", Group: "old", NewGroup: ptr("fresh"), Name: ptr("Fresh")})
		if f.live("fresh/p") == nil || f.live("old/p") != nil {
			t.Fatal("rename repath")
		}
	})

	t.Run("nested folders", func(t *testing.T) {
		f.mustSubmit(f.tokActor, "nest", groupCreate("tech", "Tech"), upsert("tech/ai-skill/index", "no heading", nil), upsert("tech/ai-skill/sub/deep", "# Deep", nil))
		if f.live("tech/ai-skill/index").Title != "Ai skill" {
			t.Fatal(f.live("tech/ai-skill/index").Title)
		}
		f.mustSubmit(f.tokActor, "rn", OpInput{Op: "group.rename", Group: "tech", NewGroup: ptr("technology")})
		if f.live("technology/ai-skill/sub/deep") == nil || f.live("technology/ai-skill/index") == nil {
			t.Fatal("nested rename")
		}
		_, err := f.submit(f.tokActor, "c1", upsert("technology/ai-skill", "x", nil))
		apiErr(t, err, 409, "")
		r := f.mustSubmit(f.tokActor, "c2", upsert("technology/leaf", "x", nil))
		_, err = f.submit(f.tokActor, "c3", upsert("technology/leaf/child", "x", nil))
		apiErr(t, err, 409, "")
		// A page can become its own folder's landing.
		f.mustSubmit(f.tokActor, "c4", OpInput{Op: "move", Path: "technology/leaf", NewPath: "technology/leaf/index", BaseRevision: &r.Revisions[0].RevisionID})
		if f.live("technology/leaf/index") == nil {
			t.Fatal("landing move")
		}
		_, err = f.submit(f.tokActor, "deep", upsert("technology/a/b/c/d/e", "x", nil))
		apiErr(t, err, 400, "")
	})

	t.Run("idempotency and token restrictions", func(t *testing.T) {
		in := SubmitInput{Message: "idem", Ops: []OpInput{upsert("idem", "x", nil)}, IdempotencyKey: ptr("key-1")}
		a, err := SubmitChangeset(ctx, f.pool, f.ws, f.tokActor, in, httpx.Meta{}, nil)
		if err != nil {
			t.Fatal(err)
		}
		b, err := SubmitChangeset(ctx, f.pool, f.ws, f.tokActor, in, httpx.Meta{}, nil)
		if err != nil || !b.Replayed || b.Changeset.ID != a.Changeset.ID || len(b.Revisions) != 1 {
			t.Fatal(b, err)
		}
		_, err = SubmitChangeset(ctx, f.pool, f.ws, f.tokActor, SubmitInput{Message: "m", Ops: in.Ops, IdempotencyKey: ptr("")}, httpx.Meta{}, nil)
		apiErr(t, err, 400, "invalid")

		scoped, _ := f.mkToken(nil, []string{"allowed"}, []string{"read", "write"})
		_, err = f.submit(access.TokenActor(scoped), "root", upsert("rootpage", "x", nil))
		apiErr(t, err, 403, "group_forbidden")
		ro, _ := f.mkToken(nil, nil, []string{"read"})
		_, err = f.submit(access.TokenActor(ro), "ro", upsert("ro", "x", nil))
		apiErr(t, err, 403, "")

		r := f.mustSubmit(f.ownActor, "admin", upsert("by-owner", "x", nil))
		if r.Changeset.Status != "applied" {
			t.Fatal(r.Changeset.Status)
		}
		viewer := f.mkUser("viewer")
		_, err = f.submit(access.UserActor(viewer), "v", upsert("v", "x", nil))
		apiErr(t, err, 403, "")
	})

	t.Run("review", func(t *testing.T) {
		f.setReview(true, false)
		r := f.mustSubmit(f.tokActor, "pending", upsert("rev-a", "a", nil), upsert("rev-b", "b", nil))
		if r.Changeset.Status != "pending" || len(r.Revisions) != 0 || f.live("rev-a") != nil {
			t.Fatal("pending wrote live")
		}
		pv, err := PreviewChangeset(ctx, f.pool, r.Changeset.ID)
		if err != nil || pv[0].Kind != "added" || pv[1].Kind != "added" || pv[0].Stale || pv[1].Stale {
			t.Fatal(pv, err)
		}
		done, err := ApproveChangeset(ctx, f.pool, f.ws, f.reviewer, r.Changeset.ID, httpx.Meta{})
		if err != nil || done.Status != "applied" || f.live("rev-a") == nil || f.live("rev-b") == nil {
			t.Fatal(done, err)
		}
		if pv, _ = PreviewChangeset(ctx, f.pool, r.Changeset.ID); *pv[0].NewContent != "a" {
			t.Fatal(pv)
		}

		_, err = f.submit(f.tokActor, "c", upsert("rev-a", "x", nil))
		apiErr(t, err, 409, "")

		a := f.live("rev-a")
		p := f.mustSubmit(f.tokActor, "edit", upsert("rev-a", "edit 1", a.HeadRevisionID))
		f.mustSubmit(f.ownActor, "direct", upsert("rev-a", "direct", a.HeadRevisionID))
		if pv, _ = PreviewChangeset(ctx, f.pool, p.Changeset.ID); !pv[0].Stale {
			t.Fatal("not stale")
		}
		_, err = ApproveChangeset(ctx, f.pool, f.ws, f.reviewer, p.Changeset.ID, httpx.Meta{})
		apiErr(t, err, 409, "stale")
		if cs, _ := store.One[Changeset](ctx, f.pool, `SELECT * FROM changesets WHERE id = $1`, p.Changeset.ID); cs.Status != "pending" {
			t.Fatal(cs.Status)
		}

		p1 := f.mustSubmit(f.tokActor, "r1", upsert("rej", "x", nil))
		_, err = RejectChangeset(ctx, f.pool, f.ws, f.reviewer, p1.Changeset.ID, " ", httpx.Meta{})
		apiErr(t, err, 400, "")
		rej, err := RejectChangeset(ctx, f.pool, f.ws, f.reviewer, p1.Changeset.ID, "off topic", httpx.Meta{})
		if err != nil || rej.Status != "rejected" || *rej.DecisionNote != "off topic" {
			t.Fatal(rej, err)
		}
		_, err = ApproveChangeset(ctx, f.pool, f.ws, f.reviewer, p1.Changeset.ID, httpx.Meta{})
		apiErr(t, err, 409, "invalid_state")
		p2 := f.mustSubmit(f.tokActor, "r2", upsert("rc", "x", nil))
		rc, err := RequestChanges(ctx, f.pool, f.ws, f.reviewer, p2.Changeset.ID, "add sources", httpx.Meta{})
		if err != nil || rc.Status != "changes_requested" {
			t.Fatal(rc, err)
		}

		own, _ := f.mkToken(&f.reviewer.ID, nil, []string{"read", "write"})
		ps := f.mustSubmit(access.TokenActor(own), "self", upsert("self", "x", nil))
		_, err = ApproveChangeset(ctx, f.pool, f.ws, f.reviewer, ps.Changeset.ID, httpx.Meta{})
		apiErr(t, err, 403, "self_approval")
		_, err = ApproveChangeset(ctx, f.pool, f.ws, f.mkUser("viewer"), ps.Changeset.ID, httpx.Meta{})
		apiErr(t, err, 403, "forbidden")
		f.setReview(true, true)
		if ok, err := ApproveChangeset(ctx, f.pool, f.ws, f.reviewer, ps.Changeset.ID, httpx.Meta{}); err != nil || ok.Status != "applied" {
			t.Fatal(ok, err)
		}
	})

	t.Run("marks attachments linked on apply", func(t *testing.T) {
		f.setReview(false, false)
		var id string
		if err := f.pool.QueryRow(ctx, `INSERT INTO attachments (workspace_id, sha256, filename, mime, size, blob_key, uploaded_by_type, uploaded_by_id)
			VALUES ($1, $2, 'x.png', 'image/png', 1, 'ff/ff/x', 'token', $3) RETURNING id`, f.ws.ID, strings.Repeat("f", 64), f.token.ID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		f.mustSubmit(f.tokActor, "att", upsert("with-att", "![x](att:"+strings.ToUpper(id)+")", nil))
		var linked bool
		_ = f.pool.QueryRow(ctx, `SELECT first_linked_at IS NOT NULL FROM attachments WHERE id = $1`, id).Scan(&linked)
		if !linked {
			t.Fatal("not linked")
		}
	})

	t.Run("audit rows carry SQL NULL before on create", func(t *testing.T) {
		var isNull bool
		if err := f.pool.QueryRow(ctx, `SELECT before IS NULL FROM audit_events WHERE workspace_id = $1 AND action = 'page.create' LIMIT 1`, f.ws.ID).Scan(&isNull); err != nil || !isNull {
			t.Fatal("before should be SQL NULL", err)
		}
	})
}
