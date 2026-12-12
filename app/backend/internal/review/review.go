// Package review is ATLAS Review: agents submit a task, plan or RFC as Markdown; a human approves,
// rejects or requests changes. Scoped to a review project, not a document workspace; audit rows carry
// workspace_id NULL and the project slug. Port of app/frontend/src/lib/reviews.ts, review-projects.ts and
// app/frontend/src/app/api/v1/_lib/reviews.ts.
package review

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf16"

	"github.com/aetosky/atlas/be/internal/access"
	"github.com/aetosky/atlas/be/internal/audit"
	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/aetosky/atlas/be/internal/store"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var Statuses = []string{"submitted", "changes_requested", "approved", "rejected"}

const (
	MaxReviewChars = 1 << 20
	maxNote        = 10_000
)

type Document struct {
	ID          string    `db:"id"`
	ProjectID   string    `db:"project_id"`
	TaskID      string    `db:"task_id"`
	Kind        string    `db:"kind"`
	RfcNo       *int      `db:"rfc_no"`
	Title       string    `db:"title"`
	Status      string    `db:"status"`
	CurrentRev  int       `db:"current_rev"`
	ApprovedRev *int      `db:"approved_rev"`
	CreatedAt   time.Time `db:"created_at"`
	UpdatedAt   time.Time `db:"updated_at"`
}

type Revision struct {
	DocumentID  string    `db:"document_id"`
	Rev         int       `db:"rev"`
	Content     string    `db:"content"`
	AuthorType  string    `db:"author_type"`
	AuthorID    *string   `db:"author_id"`
	AuthorLabel string    `db:"author_label"`
	CreatedAt   time.Time `db:"created_at"`
}

type Decision struct {
	ID            int64     `db:"id"`
	DocumentID    string    `db:"document_id"`
	Rev           int       `db:"rev"`
	Status        string    `db:"status"`
	Reason        string    `db:"reason"`
	ReviewerID    *string   `db:"reviewer_id"`
	ReviewerLabel string    `db:"reviewer_label"`
	CreatedAt     time.Time `db:"created_at"`
}

type Comment struct {
	ID          int64     `db:"id"`
	DocumentID  string    `db:"document_id"`
	Rev         int       `db:"rev"`
	Body        string    `db:"body"`
	AuthorID    *string   `db:"author_id"`
	AuthorLabel string    `db:"author_label"`
	Resolved    bool      `db:"resolved"`
	CreatedAt   time.Time `db:"created_at"`
}

func FormatRfc(n *int) *string {
	if n == nil {
		return nil
	}
	s := fmt.Sprintf("RFC-%04d", *n)
	return &s
}

func ProjectPath(slug string) string { return "/review/" + slug }

func ReviewPath(slug, taskID string) string {
	return ProjectPath(slug) + "/" + encodeURIComponent(taskID)
}

// SubmitInput is the validated submit body.
type SubmitInput struct {
	TaskID  string
	Kind    string
	RfcNo   *int
	Content string
}

var taskIDRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

// ParseSubmit validates a decoded JSON body ({task_id, content, kind?, rfc_no?}) with the same
// messages, in the same order, as the Node zod schema.
func ParseSubmit(input any) (SubmitInput, error) {
	var in SubmitInput
	obj, ok := input.(map[string]any)
	if !ok {
		return in, invalid("Invalid input: expected object, received " + jsType(input))
	}
	var issues []string
	if v, ok := obj["task_id"].(string); !ok {
		issues = append(issues, "Invalid input: expected string, received "+jsTypeKey(obj, "task_id"))
	} else if !taskIDRe.MatchString(v) {
		issues = append(issues, "task_id must match [A-Za-z0-9._:-]{1,128}")
	} else if v == "settings" { // the project settings page is /review/{project}/settings
		issues = append(issues, "task_id 'settings' is reserved")
	} else {
		in.TaskID = v
	}
	switch k, present := obj["kind"]; {
	case !present:
		in.Kind = "task"
	case k == "task" || k == "rfc":
		in.Kind = k.(string)
	default:
		issues = append(issues, `Invalid option: expected one of "task"|"rfc"`)
	}
	if v, present := obj["rfc_no"]; present && v != nil {
		if f, ok := v.(float64); !ok {
			issues = append(issues, "Invalid input: expected number, received "+jsType(v))
		} else if f != math.Trunc(f) {
			issues = append(issues, "Invalid input: expected int, received number")
		} else {
			const safe = 9007199254740991
			if f > safe {
				issues = append(issues, "Too big: expected int to be <=9007199254740991")
			} else if f < -safe {
				issues = append(issues, "Too small: expected int to be >=-9007199254740991")
			}
			if f <= 0 {
				issues = append(issues, "Too small: expected number to be >0")
			} else if f <= safe {
				n := int(f)
				in.RfcNo = &n
			}
		}
	}
	if v, ok := obj["content"].(string); !ok {
		issues = append(issues, "Invalid input: expected string, received "+jsTypeKey(obj, "content"))
	} else {
		if jsTrim(v) == "" {
			issues = append(issues, "content is required")
		}
		if jsLen(v) > MaxReviewChars {
			issues = append(issues, "content exceeds 1 MiB")
		}
		if strings.ContainsRune(v, 0) {
			issues = append(issues, "content must not contain NUL bytes")
		}
		in.Content = v
	}
	if len(issues) > 0 {
		return in, invalid(strings.Join(issues, "; "))
	}
	return in, nil
}

type SubmitResult struct {
	Doc             Document
	Created         bool
	RevisionCreated bool
}

// Submit upserts by task_id under a row lock. Same content again changes nothing, so retries are safe.
// input is the decoded JSON body (validated by ParseSubmit).
func Submit(ctx context.Context, pool *pgxpool.Pool, p *store.ReviewProject, actor audit.Actor, input any, meta httpx.Meta) (*SubmitResult, error) {
	rq, err := ParseSubmit(input)
	if err != nil {
		return nil, err
	}
	var res *SubmitResult
	err = store.Tx(ctx, pool, func(tx pgx.Tx) error {
		doc, err := store.One[Document](ctx, tx, `SELECT * FROM review_documents WHERE project_id = $1 AND task_id = $2 LIMIT 1 FOR UPDATE`, p.ID, rq.TaskID)
		if err != nil {
			return err
		}
		if doc == nil {
			rfcNo := rq.RfcNo
			if rq.Kind == "rfc" {
				if rq.RfcNo != nil {
					return invalid("rfc_no is allocated by the server for kind rfc")
				}
				var n int
				if err := tx.QueryRow(ctx, `UPDATE review_projects SET rfc_seq = rfc_seq + 1 WHERE id = $1 RETURNING rfc_seq`, p.ID).Scan(&n); err != nil {
					return err
				}
				rfcNo = &n
			}
			title, err := deriveTitle(rq.Content, rq.TaskID)
			if err != nil {
				return err
			}
			created, err := store.One[Document](ctx, tx, `INSERT INTO review_documents (project_id, task_id, kind, rfc_no, title)
				VALUES ($1,$2,$3,$4,$5) RETURNING *`, p.ID, rq.TaskID, rq.Kind, rfcNo, title)
			if err != nil {
				return err
			}
			if err := insertRevision(ctx, tx, created.ID, 1, rq.Content, actor); err != nil {
				return err
			}
			if err := audit.Record(ctx, tx, audit.Event{Actor: actor, Action: "review.submit", EntityType: "review", EntityID: &created.ID,
				After: map[string]any{"project": p.Slug, "task_id": rq.TaskID, "kind": rq.Kind, "rfc_no": rfcNo, "revision": 1}, Meta: meta}); err != nil {
				return err
			}
			res = &SubmitResult{Doc: *created, Created: true, RevisionCreated: true}
			return nil
		}

		if rq.Kind != doc.Kind {
			return invalid("kind cannot change after creation")
		}
		rfcChanged := rq.RfcNo != nil && (doc.RfcNo == nil || *rq.RfcNo != *doc.RfcNo)
		if doc.Kind == "rfc" && rfcChanged {
			return invalid("rfc_no of an rfc cannot be changed")
		}
		var cur string
		if err := tx.QueryRow(ctx, `SELECT content FROM review_revisions WHERE document_id = $1 AND rev = $2`, doc.ID, doc.CurrentRev).Scan(&cur); err != nil {
			return err
		}
		if cur == rq.Content {
			// No-op resubmit: status kept; only a changed task reference is saved.
			if doc.Kind == "task" && rfcChanged {
				u, err := store.One[Document](ctx, tx, `UPDATE review_documents SET rfc_no = $2 WHERE id = $1 RETURNING *`, doc.ID, rq.RfcNo)
				if err != nil {
					return err
				}
				doc = u
			}
			res = &SubmitResult{Doc: *doc}
			return nil
		}
		rev := doc.CurrentRev + 1
		title, err := deriveTitle(rq.Content, rq.TaskID)
		if err != nil {
			return err
		}
		if err := insertRevision(ctx, tx, doc.ID, rev, rq.Content, actor); err != nil {
			return err
		}
		rfcNo := doc.RfcNo
		if doc.Kind == "task" && rq.RfcNo != nil {
			rfcNo = rq.RfcNo
		}
		u, err := store.One[Document](ctx, tx, `UPDATE review_documents SET current_rev = $2, status = 'submitted', rfc_no = $3, title = $4, updated_at = now()
			WHERE id = $1 RETURNING *`, doc.ID, rev, rfcNo, title)
		if err != nil {
			return err
		}
		if err := audit.Record(ctx, tx, audit.Event{Actor: actor, Action: "review.revise", EntityType: "review", EntityID: &doc.ID,
			Before: map[string]any{"revision": doc.CurrentRev, "status": doc.Status},
			After:  map[string]any{"project": p.Slug, "revision": rev, "status": "submitted"}, Meta: meta}); err != nil {
			return err
		}
		res = &SubmitResult{Doc: *u, RevisionCreated: true}
		return nil
	})
	if store.IsUniqueViolation(err) { // two first submits of the same task_id at once
		return nil, httpx.E(409, "conflict", "Concurrent write, retry")
	}
	return res, err
}

func insertRevision(ctx context.Context, db store.DB, docID string, rev int, content string, a audit.Actor) error {
	_, err := db.Exec(ctx, `INSERT INTO review_revisions (document_id, rev, content, author_type, author_id, author_label) VALUES ($1,$2,$3,$4,$5,$6)`,
		docID, rev, content, a.Type, a.ID, a.Label)
	return err
}

// Key selects one document: exactly one of TaskID, RfcNo (kind rfc) or ID.
type Key struct {
	TaskID string
	RfcNo  int
	ID     string
}

type View struct {
	Doc           Document
	Content       string
	CurrentAuthor Revision
	Decisions     []Decision
	Comments      []Comment
	Revisions     []Revision // full: every revision; otherwise only the current one
}

// Load returns one document with current content, decisions and comments, or nil. full adds every revision.
func Load(ctx context.Context, db store.DB, projectID string, key Key, full bool) (*View, error) {
	var cond string
	var arg any
	switch {
	case key.TaskID != "":
		cond, arg = "task_id = $2", key.TaskID
	case key.RfcNo != 0:
		cond, arg = "kind = 'rfc' AND rfc_no = $2", key.RfcNo
	default:
		cond, arg = "id = $2", key.ID
	}
	doc, err := store.One[Document](ctx, db, `SELECT * FROM review_documents WHERE project_id = $1 AND `+cond+` LIMIT 1`, projectID, arg)
	if err != nil || doc == nil {
		return nil, err
	}
	v := &View{Doc: *doc}
	if v.Decisions, err = store.All[Decision](ctx, db, `SELECT * FROM review_decisions WHERE document_id = $1 ORDER BY id`, doc.ID); err != nil {
		return nil, err
	}
	if v.Comments, err = store.All[Comment](ctx, db, `SELECT * FROM review_comments WHERE document_id = $1 ORDER BY id`, doc.ID); err != nil {
		return nil, err
	}
	if full {
		v.Revisions, err = store.All[Revision](ctx, db, `SELECT * FROM review_revisions WHERE document_id = $1 ORDER BY rev`, doc.ID)
	} else {
		v.Revisions, err = store.All[Revision](ctx, db, `SELECT * FROM review_revisions WHERE document_id = $1 AND rev = $2`, doc.ID, doc.CurrentRev)
	}
	if err != nil {
		return nil, err
	}
	for _, r := range v.Revisions {
		if r.Rev == doc.CurrentRev {
			v.CurrentAuthor, v.Content = r, r.Content
		}
	}
	return v, nil
}

type Filter struct {
	Status string
	Kind   string
	RfcNo  int // the RFC and the tasks that reference it
}

type ListRow struct {
	Document
	OpenComments int `db:"open_comments"`
}

// List returns documents newest first (updated_at), at most limit (Node default 200).
func List(ctx context.Context, db store.DB, projectID string, f Filter, limit int) ([]ListRow, error) {
	conds, args := []string{"d.project_id = $1"}, []any{projectID}
	add := func(col string, v any) {
		args = append(args, v)
		conds = append(conds, fmt.Sprintf("d.%s = $%d", col, len(args)))
	}
	if f.Status != "" {
		add("status", f.Status)
	}
	if f.Kind != "" {
		add("kind", f.Kind)
	}
	if f.RfcNo != 0 {
		add("rfc_no", f.RfcNo)
	}
	args = append(args, limit)
	return store.All[ListRow](ctx, db, `SELECT d.*, (SELECT count(*)::int FROM review_comments c WHERE c.document_id = d.id AND NOT c.resolved) AS open_comments
		FROM review_documents d WHERE `+strings.Join(conds, " AND ")+fmt.Sprintf(` ORDER BY d.updated_at DESC LIMIT $%d`, len(args)), args...)
}

// Counts returns the number of documents per status (every status present).
func Counts(ctx context.Context, db store.DB, projectID string) (map[string]int, error) {
	type row struct {
		Status string `db:"status"`
		N      int    `db:"n"`
	}
	rows, err := store.All[row](ctx, db, `SELECT status, count(*)::int AS n FROM review_documents WHERE project_id = $1 GROUP BY status`, projectID)
	if err != nil {
		return nil, err
	}
	out := map[string]int{}
	for _, s := range Statuses {
		out[s] = 0
	}
	for _, r := range rows {
		out[r.Status] = r.N
	}
	return out, nil
}

func ApprovedIsCurrent(d *Document) bool {
	return d.Status == "approved" && d.ApprovedRev != nil && *d.ApprovedRev == d.CurrentRev
}

type DecisionJSON struct {
	Revision int    `json:"revision"`
	Status   string `json:"status"`
	Reason   string `json:"reason"`
	Reviewer string `json:"reviewer"`
	At       string `json:"at"`
}

type CommentJSON struct {
	ID       int64  `json:"id"`
	Revision int    `json:"revision"`
	Body     string `json:"body"`
	Author   string `json:"author"`
	Resolved bool   `json:"resolved"`
	At       string `json:"at"`
}

// ItemJSON is the document JSON agents read (same fields as wreview).
type ItemJSON struct {
	ID                string          `json:"id"`
	URL               string          `json:"url"`
	TaskID            string          `json:"task_id"`
	Kind              string          `json:"kind"`
	RfcNo             *int            `json:"rfc_no"`
	Rfc               *string         `json:"rfc"`
	Title             string          `json:"title"`
	Status            string          `json:"status"`
	CurrentRevision   int             `json:"current_revision"`
	ApprovedRevision  *int            `json:"approved_revision"`
	ApprovedIsCurrent bool            `json:"approved_is_current"`
	UpdatedAt         string          `json:"updated_at"`
	OpenComments      int             `json:"open_comments"`
	Decision          *DecisionJSON   `json:"decision"`
	Comments          []CommentJSON   `json:"comments"`
	Content           *string         `json:"content,omitempty"`
	Decisions         *[]DecisionJSON `json:"decisions,omitempty"`
}

func decisionJSON(x Decision) DecisionJSON {
	return DecisionJSON{Revision: x.Rev, Status: x.Status, Reason: x.Reason, Reviewer: x.ReviewerLabel, At: httpx.ISO(x.CreatedAt)}
}

// ToJSON renders a view; withContent adds content, history adds every decision.
func ToJSON(v *View, url string, withContent, history bool) ItemJSON {
	d := &v.Doc
	out := ItemJSON{ID: d.ID, URL: url, TaskID: d.TaskID, Kind: d.Kind, RfcNo: d.RfcNo, Rfc: FormatRfc(d.RfcNo), Title: d.Title, Status: d.Status,
		CurrentRevision: d.CurrentRev, ApprovedRevision: d.ApprovedRev, ApprovedIsCurrent: ApprovedIsCurrent(d), UpdatedAt: httpx.ISO(d.UpdatedAt),
		Comments: []CommentJSON{}}
	for _, c := range v.Comments {
		if !c.Resolved {
			out.OpenComments++
		}
		out.Comments = append(out.Comments, CommentJSON{ID: c.ID, Revision: c.Rev, Body: c.Body, Author: c.AuthorLabel, Resolved: c.Resolved, At: httpx.ISO(c.CreatedAt)})
	}
	if n := len(v.Decisions); n > 0 {
		last := decisionJSON(v.Decisions[n-1])
		out.Decision = &last
	}
	if withContent {
		out.Content = &v.Content
	}
	if history {
		all := []DecisionJSON{}
		for _, x := range v.Decisions {
			all = append(all, decisionJSON(x))
		}
		out.Decisions = &all
	}
	return out
}

type ListItemJSON struct {
	ID                string  `json:"id"`
	URL               string  `json:"url"`
	TaskID            string  `json:"task_id"`
	Kind              string  `json:"kind"`
	RfcNo             *int    `json:"rfc_no"`
	Rfc               *string `json:"rfc"`
	Title             string  `json:"title"`
	Status            string  `json:"status"`
	CurrentRevision   int     `json:"current_revision"`
	ApprovedRevision  *int    `json:"approved_revision"`
	ApprovedIsCurrent bool    `json:"approved_is_current"`
	OpenComments      int     `json:"open_comments"`
	UpdatedAt         string  `json:"updated_at"`
}

func ListToJSON(r *ListRow, url string) ListItemJSON {
	d := &r.Document
	return ListItemJSON{ID: d.ID, URL: url, TaskID: d.TaskID, Kind: d.Kind, RfcNo: d.RfcNo, Rfc: FormatRfc(d.RfcNo), Title: d.Title, Status: d.Status,
		CurrentRevision: d.CurrentRev, ApprovedRevision: d.ApprovedRev, ApprovedIsCurrent: ApprovedIsCurrent(d), OpenComments: r.OpenComments, UpdatedAt: httpx.ISO(d.UpdatedAt)}
}

func requireReviewer(ctx context.Context, db store.DB, p *store.ReviewProject, u *store.User) error {
	role, err := GetRole(ctx, db, p.ID, u.ID)
	if err != nil {
		return err
	}
	if !RoleAtLeast(role, "reviewer") {
		return httpx.E(403, "forbidden", "Reviewer role required")
	}
	return nil
}

// Decisions maps the decision input to the stored status.
var Decisions = map[string]string{"approve": "approved", "reject": "rejected", "request_changes": "changes_requested"}

// Decide records a human decision (session users only, never a token route). revision must be the one the
// reviewer read; a newer one gives 409 stale. Without allow_self_approval, a person cannot approve a
// revision they submitted through their own session (agent tokens, even their own key, do not count).
func Decide(ctx context.Context, pool *pgxpool.Pool, p *store.ReviewProject, reviewer *store.User, docID, decision string, revision int, reason string, meta httpx.Meta) (*Document, error) {
	if err := requireReviewer(ctx, pool, p, reviewer); err != nil {
		return nil, err
	}
	status, ok := Decisions[decision]
	if !ok {
		return nil, invalid("decision must be approve, reject or request_changes")
	}
	reason = jsTrim(reason)
	if status != "approved" && reason == "" {
		return nil, invalid("A reason is required to reject or request changes")
	}
	if jsLen(reason) > maxNote {
		return nil, invalid("Reason is too long")
	}
	var out *Document
	err := store.Tx(ctx, pool, func(tx pgx.Tx) error {
		doc, err := store.One[Document](ctx, tx, `SELECT * FROM review_documents WHERE id = $1 AND project_id = $2 LIMIT 1 FOR UPDATE`, docID, p.ID)
		if err != nil {
			return err
		}
		if doc == nil {
			return httpx.E(404, "not_found", "Document not found")
		}
		if revision != doc.CurrentRev {
			return httpx.E(409, "stale", "The document has a newer revision. Reload and review it.").With(map[string]any{"current_revision": doc.CurrentRev})
		}
		if status == "approved" && !p.AllowSelfApproval {
			var authorType string
			var authorID *string
			if err := tx.QueryRow(ctx, `SELECT author_type, author_id FROM review_revisions WHERE document_id = $1 AND rev = $2`, doc.ID, doc.CurrentRev).Scan(&authorType, &authorID); err != nil {
				return err
			}
			if authorType == "user" && authorID != nil && *authorID == reviewer.ID {
				return httpx.E(403, "self_approval", "You submitted this revision. Another reviewer must approve it.")
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO review_decisions (document_id, rev, status, reason, reviewer_id, reviewer_label) VALUES ($1,$2,$3,$4,$5,$6)`,
			doc.ID, doc.CurrentRev, status, reason, reviewer.ID, reviewer.Email); err != nil {
			return err
		}
		approved := doc.ApprovedRev
		if status == "approved" {
			approved = &doc.CurrentRev
		}
		if out, err = store.One[Document](ctx, tx, `UPDATE review_documents SET status = $2, approved_rev = $3, updated_at = now() WHERE id = $1 RETURNING *`, doc.ID, status, approved); err != nil {
			return err
		}
		after := map[string]any{"project": p.Slug, "status": status, "revision": doc.CurrentRev}
		if reason != "" {
			after["reason"] = reason
		}
		return audit.Record(ctx, tx, audit.Event{Actor: access.UserActor(reviewer), Action: "review." + decision, EntityType: "review", EntityID: &doc.ID,
			Before: map[string]any{"status": doc.Status}, After: after, Meta: meta})
	})
	return out, err
}

// AddComment adds a reviewer comment on the current revision.
func AddComment(ctx context.Context, db store.DB, p *store.ReviewProject, user *store.User, docID, body string, meta httpx.Meta) (*Comment, error) {
	if err := requireReviewer(ctx, db, p, user); err != nil {
		return nil, err
	}
	body = jsTrim(body)
	if body == "" || jsLen(body) > maxNote {
		return nil, invalid("Comment is required (max 10000 characters)")
	}
	doc, err := store.One[Document](ctx, db, `SELECT * FROM review_documents WHERE id = $1 AND project_id = $2 LIMIT 1`, docID, p.ID)
	if err != nil {
		return nil, err
	}
	if doc == nil {
		return nil, httpx.E(404, "not_found", "Document not found")
	}
	c, err := store.One[Comment](ctx, db, `INSERT INTO review_comments (document_id, rev, body, author_id, author_label) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
		doc.ID, doc.CurrentRev, body, user.ID, user.Email)
	if err != nil {
		return nil, err
	}
	err = audit.Record(ctx, db, audit.Event{Actor: access.UserActor(user), Action: "review.comment", EntityType: "review", EntityID: &doc.ID,
		After: map[string]any{"project": p.Slug, "comment": c.ID, "revision": doc.CurrentRev}, Meta: meta})
	return c, err
}

// ResolveComment marks a comment of this project resolved or open again.
func ResolveComment(ctx context.Context, db store.DB, p *store.ReviewProject, user *store.User, commentID int64, resolved bool) (*Comment, error) {
	if err := requireReviewer(ctx, db, p, user); err != nil {
		return nil, err
	}
	c, err := store.One[Comment](ctx, db, `UPDATE review_comments SET resolved = $3
		WHERE id = $1 AND document_id IN (SELECT id FROM review_documents WHERE project_id = $2) RETURNING *`, commentID, p.ID, resolved)
	if err != nil {
		return nil, err
	}
	if c == nil {
		return nil, httpx.E(404, "not_found", "Comment not found")
	}
	return c, nil
}

func invalid(msg string) *httpx.Error { return httpx.E(400, "invalid", msg) }

// jsLen is JavaScript String.length (UTF-16 code units).
func jsLen(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// jsTrim is JavaScript String.prototype.trim (adds U+FEFF, drops U+0085 compared to unicode.IsSpace).
func jsTrim(s string) string {
	return strings.TrimFunc(s, func(r rune) bool { return r == 0xFEFF || (r != 0x85 && unicode.IsSpace(r)) })
}

func jsType(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case []any:
		return "array"
	case map[string]any:
		return "object"
	case float64:
		return "number"
	case bool:
		return "boolean"
	case string:
		return "string"
	}
	return "unknown"
}

func jsTypeKey(obj map[string]any, k string) string {
	v, ok := obj[k]
	if !ok {
		return "undefined"
	}
	return jsType(v)
}

// encodeURIComponent matches JavaScript (url.PathEscape leaves ':' and others unescaped).
func encodeURIComponent(s string) string {
	const keep = "-_.!~*'()"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c < 0x80 && (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte(keep, c) >= 0) {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}
