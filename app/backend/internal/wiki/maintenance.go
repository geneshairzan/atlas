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

type JobReport struct {
	Candidates int
	Purged     int
	DryRun     bool
	Lines      []string
}

// PurgeUnlinkedAttachments deletes attachments no live page links (first_linked_at NULL), older than days,
// and not referenced by an open (pending / changes requested) changeset. Audited as attachment.purge (system).
// A blob file is removed only when no row uses it anymore.
func PurgeUnlinkedAttachments(ctx context.Context, pool *pgxpool.Pool, days int, dryRun bool, now time.Time) (*JobReport, error) {
	cutoff := now.Add(-time.Duration(days) * day)
	cands, err := store.All[files.Attachment](ctx, pool, `SELECT * FROM attachments WHERE first_linked_at IS NULL AND created_at < $1`, cutoff)
	if err != nil {
		return nil, err
	}
	rep := &JobReport{Candidates: len(cands), DryRun: dryRun, Lines: []string{}}
	for _, a := range cands {
		var open int
		if err := pool.QueryRow(ctx, `SELECT count(*)::int FROM changeset_ops o JOIN changesets c ON c.id = o.changeset_id
			WHERE c.workspace_id = $1 AND c.status IN ('pending', 'changes_requested') AND o.content LIKE $2`, a.WorkspaceID, "%att:"+a.ID+"%").Scan(&open); err != nil {
			return nil, err
		}
		if open > 0 {
			continue
		}
		if dryRun {
			rep.Lines = append(rep.Lines, fmt.Sprintf("would purge attachment %s %s (workspace %s)", a.ID, a.Filename, a.WorkspaceID))
			rep.Purged++
			continue
		}
		err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(ctx, `DELETE FROM attachments WHERE id = $1`, a.ID); err != nil {
				return err
			}
			return audit.Record(ctx, tx, audit.Event{WorkspaceID: &a.WorkspaceID, Actor: audit.System("system:purge-attachments"), Action: "attachment.purge",
				EntityType: "attachment", EntityID: &a.ID,
				Before: map[string]any{"filename": a.Filename, "mime": a.Mime, "size": a.Size, "sha256": a.SHA256, "created_at": httpx.ISO(a.CreatedAt)}})
		})
		if err != nil {
			return nil, err
		}
		var still int
		if err := pool.QueryRow(ctx, `SELECT count(*)::int FROM attachments WHERE sha256 = $1`, a.SHA256).Scan(&still); err != nil {
			return nil, err
		}
		if still == 0 {
			if err := files.DeleteBlob(a.BlobKey); err != nil {
				return nil, err
			}
		}
		rep.Lines = append(rep.Lines, fmt.Sprintf("purged attachment %s %s", a.ID, a.Filename))
		rep.Purged++
	}
	return rep, nil
}

// PurgeExpiredWorkspaces hard deletes workspaces soft-deleted more than RestoreDays ago.
func PurgeExpiredWorkspaces(ctx context.Context, pool *pgxpool.Pool, dryRun bool, now time.Time) (*JobReport, error) {
	expired, err := ExpiredDeletedWorkspaces(ctx, pool, now)
	if err != nil {
		return nil, err
	}
	rep := &JobReport{Candidates: len(expired), DryRun: dryRun, Lines: []string{}}
	for _, w := range expired {
		if dryRun {
			rep.Lines = append(rep.Lines, fmt.Sprintf("would purge workspace %s (deleted %s, over %d days)", w.Slug, httpx.ISO(w.DeletedAt), RestoreDays))
		} else {
			r, err := PurgeWorkspace(ctx, pool, w.ID, audit.System("system:maintenance"), httpx.Meta{})
			if err != nil {
				return nil, err
			}
			rep.Lines = append(rep.Lines, fmt.Sprintf("purged workspace %s: %d attachment row(s), %d file(s)", r.Slug, r.Attachments, r.BlobsDeleted))
		}
		rep.Purged++
	}
	return rep, nil
}

// Maintenance runs both daily jobs and prints the same lines as `npm run maintenance`.
func Maintenance(ctx context.Context, pool *pgxpool.Pool, dryRun bool, attachmentDays int, printf func(string, ...any)) error {
	prefix := ""
	if dryRun {
		prefix = "[dry run] "
	}
	now := time.Now()
	att, err := PurgeUnlinkedAttachments(ctx, pool, attachmentDays, dryRun, now)
	if err != nil {
		return err
	}
	for _, l := range att.Lines {
		printf("%s%s\n", prefix, l)
	}
	printf("%sattachments: %d candidate(s), %d purged\n", prefix, att.Candidates, att.Purged)
	ws, err := PurgeExpiredWorkspaces(ctx, pool, dryRun, now)
	if err != nil {
		return err
	}
	for _, l := range ws.Lines {
		printf("%s%s\n", prefix, l)
	}
	printf("%sworkspaces: %d expired, %d purged\n", prefix, ws.Candidates, ws.Purged)
	return nil
}
