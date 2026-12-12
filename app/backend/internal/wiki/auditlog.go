package wiki

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
)

// AuditFilters: Actor substring of the label, Action prefix, Path substring of path or entity id,
// From/To YYYY-MM-DD (UTC, inclusive). "" = no filter.
type AuditFilters struct {
	Actor, Action, Path, From, To string
}

type AuditRow struct {
	ID              int64           `db:"id"`
	TS              time.Time       `db:"ts"`
	ActorType       string          `db:"actor_type"`
	ActorLabel      string          `db:"actor_label"`
	Action          string          `db:"action"`
	EntityType      string          `db:"entity_type"`
	EntityID        *string         `db:"entity_id"`
	Before          json.RawMessage `db:"before"`
	After           json.RawMessage `db:"after"`
	ChangesetID     *string         `db:"changeset_id"`
	ChangesetNumber *int            `db:"changeset_number"`
	IP              *string         `db:"ip"`
	UserAgent       *string         `db:"user_agent"`
}

var dateRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
var likeEsc = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// ParseAuditFilters reads actor, action, path, from, to from a query string.
func ParseAuditFilters(q url.Values) AuditFilters {
	get := func(k string) string {
		if !q.Has(k) {
			return ""
		}
		return jsSlice(jsTrim(q.Get(k)), 200)
	}
	f := AuditFilters{Actor: get("actor"), Action: get("action"), Path: get("path"), From: get("from"), To: get("to")}
	if !dateRe.MatchString(f.From) {
		f.From = ""
	}
	if !dateRe.MatchString(f.To) {
		f.To = ""
	}
	return f
}

// utcDay parses YYYY-MM-DD like new Date("...T00:00:00Z"): day overflow rolls over, out-of-range is an error.
func utcDay(s string) (time.Time, error) {
	y, _ := strconv.Atoi(s[:4])
	m, _ := strconv.Atoi(s[5:7])
	d, _ := strconv.Atoi(s[8:])
	if m < 1 || m > 12 || d < 1 || d > 31 {
		return time.Time{}, fmt.Errorf("invalid date %q", s)
	}
	return time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC), nil
}

func auditWhere(workspaceID string, f AuditFilters, beforeID *int64) (string, []any, error) {
	args := []any{workspaceID}
	conds := []string{"a.workspace_id = $1"}
	add := func(cond string, v any) {
		args = append(args, v)
		conds = append(conds, strings.ReplaceAll(cond, "?", "$"+strconv.Itoa(len(args))))
	}
	if f.Actor != "" {
		add("a.actor_label ILIKE ?", "%"+likeEsc.Replace(f.Actor)+"%")
	}
	if f.Action != "" {
		add("a.action ILIKE ?", likeEsc.Replace(f.Action)+"%")
	}
	if f.Path != "" {
		add("(a.entity_id ILIKE ? OR a.before->>'path' ILIKE ? OR a.after->>'path' ILIKE ? OR a.after->>'new_path' ILIKE ?)", "%"+likeEsc.Replace(f.Path)+"%")
	}
	if f.From != "" {
		t, err := utcDay(f.From)
		if err != nil {
			return "", nil, err
		}
		add("a.ts >= ?", t)
	}
	if f.To != "" {
		t, err := utcDay(f.To)
		if err != nil {
			return "", nil, err
		}
		add("a.ts < ?", t.Add(day))
	}
	if beforeID != nil {
		add("a.id < ?", *beforeID)
	}
	return strings.Join(conds, " AND "), args, nil
}

const auditCols = `a.id, a.ts, a.actor_type, a.actor_label, a.action, a.entity_type, a.entity_id, a.before, a.after,
	a.changeset_id, c.number AS changeset_number, a.ip, a.user_agent
	FROM audit_events a LEFT JOIN changesets c ON c.id = a.changeset_id`

// QueryAudit is newest first with offset pagination (UI). page starts at 1.
func QueryAudit(ctx context.Context, db store.DB, workspaceID string, f AuditFilters, page, pageSize int) ([]AuditRow, int, error) {
	w, args, err := auditWhere(workspaceID, f, nil)
	if err != nil {
		return nil, 0, err
	}
	rows, err := store.All[AuditRow](ctx, db, fmt.Sprintf(`SELECT %s WHERE %s ORDER BY a.id DESC LIMIT %d OFFSET %d`, auditCols, w, pageSize, (page-1)*pageSize), args...)
	if err != nil {
		return nil, 0, err
	}
	var total int
	err = db.QueryRow(ctx, `SELECT count(*)::int FROM audit_events a WHERE `+w, args...).Scan(&total)
	return rows, total, err
}

// IterateAudit is newest first with keyset pagination (export / API): fn gets batches until done or it returns false.
func IterateAudit(ctx context.Context, db store.DB, workspaceID string, f AuditFilters, batch int, beforeID *int64, fn func([]AuditRow) (bool, error)) error {
	for {
		w, args, err := auditWhere(workspaceID, f, beforeID)
		if err != nil {
			return err
		}
		rows, err := store.All[AuditRow](ctx, db, fmt.Sprintf(`SELECT %s WHERE %s ORDER BY a.id DESC LIMIT %d`, auditCols, w, batch), args...)
		if err != nil || len(rows) == 0 {
			return err
		}
		if more, err := fn(rows); err != nil || !more || len(rows) < batch {
			return err
		}
		beforeID = &rows[len(rows)-1].ID
	}
}

var CSVHeader = []string{"id", "ts_utc", "actor_type", "actor", "action", "entity_type", "entity_id", "changeset", "ip", "user_agent", "before", "after"}

var formulaRe = regexp.MustCompile(`^[=+\-@\t\r]`)

// csvField quotes per RFC 4180 and prefixes leading =,+,-,@ with ' against spreadsheet formula injection.
func csvField(s *string) string {
	if s == nil {
		return ""
	}
	v := *s
	if formulaRe.MatchString(v) {
		v = "'" + v
	}
	if strings.ContainsAny(v, "\",\r\n") || v != jsTrim(v) {
		return `"` + strings.ReplaceAll(v, `"`, `""`) + `"`
	}
	return v
}

func rawField(r json.RawMessage) *string {
	if len(r) == 0 || string(r) == "null" {
		return nil
	}
	var b bytes.Buffer
	if json.Compact(&b, r) != nil {
		return ptr(string(r))
	}
	return ptr(b.String())
}

func CSVRow(r AuditRow) string {
	cs := ""
	if r.ChangesetNumber != nil {
		cs = "#" + strconv.Itoa(*r.ChangesetNumber)
	}
	fields := []*string{ptr(strconv.FormatInt(r.ID, 10)), ptr(httpx.ISO(r.TS)), &r.ActorType, &r.ActorLabel, &r.Action, &r.EntityType, r.EntityID,
		&cs, r.IP, r.UserAgent, rawField(r.Before), rawField(r.After)}
	out := make([]string, len(fields))
	for i, f := range fields {
		out[i] = csvField(f)
	}
	return strings.Join(out, ",")
}

type AuditJSON struct {
	ID              int64           `json:"id"`
	TS              string          `json:"ts"`
	ActorType       string          `json:"actor_type"`
	Actor           string          `json:"actor"`
	Action          string          `json:"action"`
	EntityType      string          `json:"entity_type"`
	EntityID        *string         `json:"entity_id"`
	ChangesetID     *string         `json:"changeset_id"`
	ChangesetNumber *int            `json:"changeset_number"`
	IP              *string         `json:"ip"`
	UserAgent       *string         `json:"user_agent"`
	Before          json.RawMessage `json:"before"`
	After           json.RawMessage `json:"after"`
}

func nullRaw(r json.RawMessage) json.RawMessage {
	if len(r) == 0 {
		return json.RawMessage("null")
	}
	return r
}

func JSONRow(r AuditRow) AuditJSON {
	return AuditJSON{r.ID, httpx.ISO(r.TS), r.ActorType, r.ActorLabel, r.Action, r.EntityType, r.EntityID, r.ChangesetID, r.ChangesetNumber,
		r.IP, r.UserAgent, nullRaw(r.Before), nullRaw(r.After)}
}
