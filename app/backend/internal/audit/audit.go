// Package audit appends rows to audit_events. Never update or delete them.
package audit

import (
	"context"

	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
)

// Actor: Type "user" | "token" | "system"; ID is nil for system.
type Actor struct {
	Type  string
	ID    *string
	Label string
}

func System(label string) Actor { return Actor{Type: "system", Label: label} }

type Event struct {
	WorkspaceID *string
	Actor       Actor
	Action      string // dotted verb, e.g. "page.update"
	EntityType  string
	EntityID    *string
	Before      any // JSON; nil = null
	After       any
	ChangesetID *string
	Meta        httpx.Meta
}

// Record appends one event. Pass the transaction so the event commits with the change.
func Record(ctx context.Context, db store.DB, e Event) error {
	_, err := db.Exec(ctx, `INSERT INTO audit_events
		(workspace_id, actor_type, actor_id, actor_label, action, entity_type, entity_id, before, after, changeset_id, ip, user_agent)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
		e.WorkspaceID, e.Actor.Type, e.Actor.ID, e.Actor.Label, e.Action, e.EntityType, e.EntityID,
		e.Before, e.After, e.ChangesetID, e.Meta.IP, e.Meta.UserAgent)
	return err
}
