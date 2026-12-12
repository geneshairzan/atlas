package wiki

import (
	"context"
	"strings"

	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
)

// FileChange is one op of a changeset with old/new content for the diff view (JSON as the API returns it).
type FileChange struct {
	Seq            int     `json:"seq"`
	Op             string  `json:"op"`
	Kind           string  `json:"kind"` // added | modified | deleted | moved | group
	Path           *string `json:"path"`
	NewPath        *string `json:"new_path"`
	Group          *string `json:"group"`
	OldContent     *string `json:"old_content"`
	NewContent     *string `json:"new_content"`
	BaseRevisionID *string `json:"base_revision"`
	LiveRevisionID *string `json:"live_revision"`
	Stale          bool    `json:"stale"` // pending only: live head != base
	Summary        *string `json:"summary"`
}

func groupSummary(op OpInput) string {
	switch op.Op {
	case "group.create":
		return "Create group '" + op.Group + "' (" + deref(op.Name) + ")"
	case "group.rename":
		var parts []string
		if op.NewGroup != nil && *op.NewGroup != op.Group {
			parts = append(parts, "slug -> '"+*op.NewGroup+"'")
		}
		if deref(op.Name) != "" {
			parts = append(parts, "name -> '"+*op.Name+"'")
		}
		if op.Description != nil {
			parts = append(parts, "description updated")
		}
		s := strings.Join(parts, ", ")
		if s == "" {
			s = "no changes"
		}
		return "Change group '" + op.Group + "': " + s
	case "group.delete":
		return "Delete group '" + op.Group + "'"
	}
	return ""
}

func groupChange(seq int, op OpInput) FileChange {
	return FileChange{Seq: seq, Op: op.Op, Kind: "group", Group: ptr(op.Group), Summary: ptr(groupSummary(op))}
}

// PreviewChangeset: for pending (and rejected / changes requested) the diff is against live state;
// for applied it is against the revision before.
func PreviewChangeset(ctx context.Context, db store.DB, changesetID string) ([]FileChange, error) {
	cs, err := store.One[Changeset](ctx, db, `SELECT * FROM changesets WHERE id = $1 LIMIT 1`, changesetID)
	if err != nil {
		return nil, err
	}
	if cs == nil {
		return nil, httpx.E(404, "not_found", "Changeset not found")
	}
	ops, err := opsOf(ctx, db, cs.ID)
	if err != nil {
		return nil, err
	}
	result := []FileChange{}

	if cs.Status == "applied" {
		revs, err := store.All[Revision](ctx, db, `SELECT * FROM revisions WHERE changeset_id = $1`, cs.ID)
		if err != nil {
			return nil, err
		}
		prevContent := func(rev *Revision) (*string, error) {
			if rev == nil || rev.Number <= 1 {
				return nil, nil
			}
			p, err := store.One[Revision](ctx, db, `SELECT * FROM revisions WHERE page_id = $1 AND number = $2 LIMIT 1`, rev.PageID, rev.Number-1)
			if err != nil || p == nil || p.Deleted {
				return nil, err
			}
			return &p.Content, nil
		}
		for seq, op := range ops {
			if strings.HasPrefix(op.Op, "group.") {
				result = append(result, groupChange(seq, op))
				continue
			}
			target := op.Path
			if op.Op == "move" {
				target = op.NewPath
			}
			var rev *Revision
			for i := range revs {
				if revs[i].Path == target && revs[i].Deleted == (op.Op == "delete") {
					rev = &revs[i]
					break
				}
			}
			f := FileChange{Seq: seq, Op: op.Op, Path: ptr(op.Path), BaseRevisionID: op.BaseRevision}
			var revContent *string
			if rev != nil {
				f.LiveRevisionID, revContent = &rev.ID, &rev.Content
			}
			switch op.Op {
			case "upsert":
				old, err := prevContent(rev)
				if err != nil {
					return nil, err
				}
				f.Kind, f.OldContent, f.NewContent = "modified", old, revContent
				if old == nil {
					f.Kind = "added"
				}
				if revContent == nil {
					f.NewContent = ptr(op.Content)
				}
			case "delete":
				f.Kind, f.OldContent = "deleted", revContent
			case "move":
				old, err := prevContent(rev)
				if err != nil {
					return nil, err
				}
				f.Kind, f.NewPath, f.OldContent, f.NewContent = "moved", ptr(op.NewPath), old, revContent
				if revContent == nil {
					f.NewContent = old
				}
			}
			result = append(result, f)
		}
		return result, nil
	}

	// Not applied: compare against live state.
	liveFor := func(path string) (*Revision, error) {
		return store.One[Revision](ctx, db, `SELECT r.* FROM pages p JOIN revisions r ON r.id = p.head_revision_id
			WHERE p.workspace_id = $1 AND p.path = $2 AND p.deleted_at IS NULL LIMIT 1`, cs.WorkspaceID, path)
	}
	for seq, op := range ops {
		if strings.HasPrefix(op.Op, "group.") {
			var exists bool
			if err := db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM groups WHERE workspace_id = $1 AND slug = $2)`, cs.WorkspaceID, op.Group).Scan(&exists); err != nil {
				return nil, err
			}
			f := groupChange(seq, op)
			f.Stale = (op.Op == "group.create" && exists) || (op.Op != "group.create" && !exists)
			result = append(result, f)
			continue
		}
		live, err := liveFor(op.Path)
		if err != nil {
			return nil, err
		}
		f := FileChange{Seq: seq, Op: op.Op, Path: ptr(op.Path), BaseRevisionID: op.BaseRevision}
		if live != nil {
			f.LiveRevisionID, f.OldContent = &live.ID, &live.Content
		}
		baseMatches := deref(op.BaseRevision) == deref(f.LiveRevisionID) && (op.BaseRevision == nil) == (f.LiveRevisionID == nil)
		switch op.Op {
		case "upsert":
			f.Kind, f.NewContent, f.Stale = "modified", ptr(op.Content), !baseMatches
			if live == nil {
				f.Kind = "added"
			}
		case "delete":
			f.Kind, f.Stale = "deleted", live == nil || !baseMatches
		case "move":
			target, err := liveFor(op.NewPath)
			if err != nil {
				return nil, err
			}
			f.Kind, f.NewPath, f.NewContent, f.Stale = "moved", ptr(op.NewPath), f.OldContent, live == nil || !baseMatches || target != nil
		}
		result = append(result, f)
	}
	return result, nil
}
