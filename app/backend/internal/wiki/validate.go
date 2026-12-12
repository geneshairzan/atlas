package wiki

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"

	"github.com/aetosky/atlas/be/internal/httpx"
	"github.com/jackc/pgx/v5"
)

// Port of the zod SubmitSchema: same rules, issue paths and (zod v4 English) messages.

// OpInput is one changeset operation. Pointers distinguish "missing" from a value where the rules need it.
type OpInput struct {
	Op           string  `json:"op"`
	Path         string  `json:"path"`
	NewPath      string  `json:"new_path"`
	Content      string  `json:"content"`
	BaseRevision *string `json:"base_revision"` // nil = null (upsert: create)
	Group        string  `json:"group"`
	Name         *string `json:"name,omitempty"`
	Description  *string `json:"description,omitempty"`
	NewGroup     *string `json:"new_group,omitempty"`
}

type SubmitInput struct {
	Message        string    `json:"message"`
	Ops            []OpInput `json:"ops"`
	IdempotencyKey *string   `json:"idempotencyKey,omitempty"`
}

var zodUUID = regexp.MustCompile(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$`)

var opNames = []string{"upsert", "delete", "move", "group.create", "group.rename", "group.delete"}

type issue struct {
	Path    string `json:"path"`
	Message string `json:"message"`
	abort   bool
}

type zv struct{ issues []issue }

func typeName(v any) string {
	switch v.(type) {
	case nil:
		return "null"
	case string:
		return "string"
	case float64, json.Number:
		return "number"
	case bool:
		return "boolean"
	case []any:
		return "array"
	}
	return "object"
}

func (z *zv) add(path []string, msg string, abort bool) {
	z.issues = append(z.issues, issue{strings.Join(path, "."), msg, abort})
}

func (z *zv) typeErr(path []string, expected string, v any, present bool) {
	got := typeName(v)
	if !present {
		got = "undefined"
	}
	z.add(path, "Invalid input: expected "+expected+", received "+got, true)
}

type strRule struct {
	min, max int // -1 = none
	trim     bool
	uuid     bool
	optional bool
	nullable bool
}

// str validates a string field of obj; returns the (possibly trimmed) value and whether it is set (not null/missing).
func (z *zv) str(obj map[string]any, key string, path []string, r strRule) (string, bool) {
	v, present := obj[key]
	p := append(append([]string{}, path...), key)
	if !present && r.optional {
		return "", false
	}
	if present && v == nil && r.nullable {
		return "", false
	}
	s, ok := v.(string)
	if !ok {
		z.typeErr(p, "string", v, present)
		return "", false
	}
	if r.trim {
		s = jsTrim(s)
	}
	n := jsLen(s)
	if r.min >= 0 && n < r.min {
		z.add(p, "Too small: expected string to have >="+strconv.Itoa(r.min)+" characters", false)
	}
	if r.max >= 0 && n > r.max {
		z.add(p, "Too big: expected string to have <="+strconv.Itoa(r.max)+" characters", false)
	}
	if r.uuid && !zodUUID.MatchString(s) {
		z.add(p, "Invalid UUID", false)
	}
	return s, true
}

var (
	rPagePath = strRule{min: 1, max: 200}
	rGroup    = strRule{min: 1, max: 80}
	rRev      = strRule{min: -1, max: -1, uuid: true}
	rName     = strRule{min: 1, max: 120, trim: true}
	rDesc     = strRule{min: -1, max: 2000, optional: true}
)

func opt(s string, set bool) *string {
	if !set {
		return nil
	}
	return &s
}

func (z *zv) op(v any, path []string) OpInput {
	obj, ok := v.(map[string]any)
	if !ok {
		z.typeErr(path, "object", v, true)
		return OpInput{}
	}
	name, _ := obj["op"].(string)
	known := false
	for _, n := range opNames {
		known = known || n == name
	}
	if !known {
		z.add(append(append([]string{}, path...), "op"), "Invalid discriminator value. Expected 'upsert' | 'delete' | 'move' | 'group.create' | 'group.rename' | 'group.delete'", true)
		return OpInput{}
	}
	o := OpInput{Op: name}
	switch name {
	case "upsert":
		o.Path, _ = z.str(obj, "path", path, rPagePath)
		o.Content, _ = z.str(obj, "content", path, strRule{min: -1, max: MaxContentChars})
		r := rRev
		r.nullable = true
		o.BaseRevision = opt(z.str(obj, "base_revision", path, r))
	case "delete", "move":
		o.Path, _ = z.str(obj, "path", path, rPagePath)
		if name == "move" {
			o.NewPath, _ = z.str(obj, "new_path", path, rPagePath)
		}
		o.BaseRevision = opt(z.str(obj, "base_revision", path, rRev))
	case "group.create":
		o.Group, _ = z.str(obj, "group", path, rGroup)
		o.Name = opt(z.str(obj, "name", path, rName))
		o.Description = opt(z.str(obj, "description", path, rDesc))
	case "group.rename":
		o.Group, _ = z.str(obj, "group", path, rGroup)
		n := rName
		n.optional = true
		o.Name = opt(z.str(obj, "name", path, n))
		o.Description = opt(z.str(obj, "description", path, rDesc))
		g := rGroup
		g.optional = true
		o.NewGroup = opt(z.str(obj, "new_group", path, g))
	case "group.delete":
		o.Group, _ = z.str(obj, "group", path, rGroup)
	}
	return o
}

// parseSubmit validates the raw body {message, ops, idempotencyKey} like SubmitSchema.safeParse.
func parseSubmit(raw map[string]any) (SubmitInput, error) {
	var z zv
	var in SubmitInput
	in.Message, _ = z.str(raw, "message", nil, strRule{min: 1, max: 1000, trim: true})
	if v, present := raw["ops"]; !present || typeName(v) != "array" {
		z.typeErr([]string{"ops"}, "array", v, present)
	} else {
		list := v.([]any)
		start := len(z.issues)
		in.Ops = make([]OpInput, len(list))
		for i, e := range list {
			in.Ops[i] = z.op(e, []string{"ops", strconv.Itoa(i)})
		}
		aborted := false
		for _, is := range z.issues[start:] {
			aborted = aborted || is.abort
		}
		if !aborted && len(list) < 1 {
			z.add([]string{"ops"}, "Too small: expected array to have >=1 items", false)
		}
		if !aborted && len(list) > 500 {
			z.add([]string{"ops"}, "Too big: expected array to have <=500 items", false)
		}
	}
	in.IdempotencyKey = opt(z.str(raw, "idempotencyKey", nil, strRule{min: 1, max: 200, optional: true}))
	if len(z.issues) > 0 {
		return in, httpx.E(400, "invalid", "Invalid changeset").With(z.issues)
	}
	return in, nil
}

// toRaw turns a typed input into the generic shape parseSubmit checks (Go callers get the same validation).
func toRaw(in SubmitInput) map[string]any {
	b, _ := json.Marshal(in)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	if in.Ops == nil {
		m["ops"] = []any{}
	}
	return m
}

func noRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }
