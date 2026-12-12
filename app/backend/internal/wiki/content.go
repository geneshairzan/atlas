package wiki

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"github.com/aetosky/atlas/be/internal/httpx"
)

// MaxContentChars is the page content limit in UTF-16 units (JavaScript string length).
const MaxContentChars = 500_000

var (
	fmRe    = regexp.MustCompile(`\A---\r?\n((?s:.*?))\r?\n---(?:\r?\n|\z)`)
	fenceRe = regexp.MustCompile("(?ms)^(?:```.*?^```|~~~.*?^~~~)")
	// JavaScript "." stops at \r and "$" (multiline) matches before \r.
	h1Re      = regexp.MustCompile(`(?m)^#[ \t]+([^\r\n]+?)[ \t]*#*[ \t]*(?:\r|$)`)
	hyphensRe = regexp.MustCompile(`-+`)
	attRe     = regexp.MustCompile(`(?i)att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`)
)

// Frontmatter is what the engine needs from the YAML block: whether a string title is set.
type Frontmatter struct {
	Title *string // nil when absent or not a string
}

// SplitFrontmatter splits YAML frontmatter from the body. Invalid YAML or a non-mapping is 400 invalid_frontmatter.
func SplitFrontmatter(content, path string) (Frontmatter, string, error) {
	m := fmRe.FindStringSubmatchIndex(content)
	if m == nil {
		return Frontmatter{}, content, nil
	}
	fm, err := parseYAMLMapping(content[m[2]:m[3]])
	if err != nil {
		in := ""
		if path != "" {
			in = " in '" + path + "'"
		}
		var details any
		if path != "" {
			details = map[string]string{"path": path}
		} else {
			details = map[string]any{}
		}
		msg := "Invalid frontmatter" + in + ": " + err.Error()
		if err == errNotMapping {
			msg = "Frontmatter must be a YAML mapping" + in
		}
		return fm, "", httpx.E(400, "invalid_frontmatter", msg).With(details)
	}
	return fm, content[m[1]:], nil
}

// HumanizeSlug: "my-page" -> "My page".
func HumanizeSlug(slug string) string {
	s := jsTrim(hyphensRe.ReplaceAllString(slug, " "))
	if s == "" {
		return slug
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// DeriveTitle: frontmatter title, else first "# H1" outside code fences, else fallback (humanized slug when "").
func DeriveTitle(content, slug, fallback, path string) (string, error) {
	fm, body, err := SplitFrontmatter(content, path)
	if err != nil {
		return "", err
	}
	if fm.Title != nil && jsTrim(*fm.Title) != "" {
		return jsSlice(jsTrim(*fm.Title), 300), nil
	}
	if h := h1Re.FindStringSubmatch(fenceRe.ReplaceAllString(body, "")); h != nil {
		return jsSlice(jsTrim(h[1]), 300), nil
	}
	if fallback != "" {
		return fallback, nil
	}
	return HumanizeSlug(slug), nil
}

// AttachmentRefs returns the attachment ids referenced as att:<uuid>, lowercased and unique, in order.
func AttachmentRefs(content string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, m := range attRe.FindAllStringSubmatch(content, -1) {
		id := strings.ToLower(m[1])
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}

// ---- Minimal YAML check ------------------------------------------------------
// shortcut: a hand-written subset of YAML (no YAML module allowed). It rejects clear syntax errors
// and non-mapping documents and reads a top-level `title`; error wording differs from the Node yaml
// library. Upgrade to a real parser if agents start writing complex frontmatter.

var errNotMapping = fmt.Errorf("not a mapping")

var (
	yamlNullRe  = regexp.MustCompile(`^(?:~|null|Null|NULL)?$`)
	yamlBoolRe  = regexp.MustCompile(`^(?:true|True|TRUE|false|False|FALSE)$`)
	yamlIntRe   = regexp.MustCompile(`^(?:[-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+)$`)
	yamlFloatRe = regexp.MustCompile(`^(?:[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.nan|\.NaN|\.NAN)$`)
)

func indentOf(l string) int { return len(l) - len(strings.TrimLeft(l, " ")) }

func isBlankOrComment(l string) bool {
	t := strings.TrimSpace(l)
	return t == "" || strings.HasPrefix(t, "#")
}

// scanQuoted returns the index just past the closing quote of a quoted scalar starting at s[0], or -1.
func scanQuoted(s string) int {
	q := s[0]
	for i := 1; i < len(s); i++ {
		switch {
		case q == '"' && s[i] == '\\':
			i++
		case s[i] == q && q == '\'' && i+1 < len(s) && s[i+1] == '\'':
			i++
		case s[i] == q:
			return i + 1
		}
	}
	return -1
}

// flowBalanced reports whether a flow collection ([...] or {...}) closes, ignoring quoted text.
func flowBalanced(s string) bool {
	depth := 0
	for i := 0; i < len(s); i++ {
		switch c := s[i]; c {
		case '"', '\'':
			if i == 0 || strings.ContainsRune(" \t[{,:", rune(s[i-1])) {
				j := scanQuoted(s[i:])
				if j < 0 {
					return false
				}
				i += j - 1
			}
		case '[', '{':
			depth++
		case ']', '}':
			depth--
			if depth < 0 {
				return false
			}
			if depth == 0 {
				rest := strings.TrimSpace(s[i+1:])
				return rest == "" || strings.HasPrefix(rest, "#")
			}
		case '#':
			if i > 0 && (s[i-1] == ' ' || s[i-1] == '\t') {
				for i < len(s) && s[i] != '\n' {
					i++
				}
			}
		}
	}
	return false
}

func stripComment(v string) string {
	if i := strings.Index(v, " #"); i >= 0 {
		v = v[:i]
	}
	return strings.TrimSpace(v)
}

func parseYAMLMapping(src string) (Frontmatter, error) {
	var fm Frontmatter
	lines := strings.Split(strings.ReplaceAll(src, "\r\n", "\n"), "\n")
	first := -1
	for i, l := range lines {
		if strings.HasPrefix(l, "\t") {
			return fm, fmt.Errorf("tabs are not allowed as indentation (line %d)", i+1)
		}
		if first < 0 && !isBlankOrComment(l) && strings.TrimSpace(l) != "---" {
			first = i
		}
	}
	if first < 0 {
		return fm, nil // empty document is null, read as {}
	}
	head := strings.TrimSpace(lines[first])
	switch {
	case head == "-" || strings.HasPrefix(head, "- "):
		return fm, errNotMapping
	case head[0] == '[' || head[0] == '{':
		if !flowBalanced(strings.Join(lines[first:], "\n")) {
			return fm, fmt.Errorf("unterminated flow collection (line %d)", first+1)
		}
		if head[0] == '[' {
			return fm, errNotMapping
		}
		return fm, nil
	}

	seen := map[string]bool{}
	var lastKey string
	lastEmpty := false
	for i := first; i < len(lines); i++ {
		l := lines[i]
		if isBlankOrComment(l) {
			continue
		}
		if indentOf(l) > 0 || (lastEmpty && (strings.HasPrefix(l, "- ") || l == "-")) {
			if lastKey == "" {
				return fm, fmt.Errorf("unexpected indentation (line %d)", i+1)
			}
			continue // nested value of the previous key
		}
		var key, rest string
		if l[0] == '"' || l[0] == '\'' {
			j := scanQuoted(l)
			if j < 0 {
				return fm, fmt.Errorf("missing closing quote (line %d)", i+1)
			}
			key, rest = l[1:j-1], strings.TrimLeft(l[j:], " ")
			if !strings.HasPrefix(rest, ":") {
				return fm, fmt.Errorf("implicit keys need to be followed by map values (line %d)", i+1)
			}
			rest = rest[1:]
		} else {
			if strings.ContainsRune("-[]{}:,?|>&*!%@`", rune(l[0])) && !(l[0] == '-' && len(l) > 1 && l[1] != ' ') {
				return fm, fmt.Errorf("unexpected character %q (line %d)", l[0], i+1)
			}
			j := strings.Index(l, ": ")
			if j < 0 && strings.HasSuffix(l, ":") {
				j = len(l) - 1
			}
			if j < 0 {
				if i == first {
					return fm, errNotMapping // plain scalar document
				}
				return fm, fmt.Errorf("implicit keys need to be followed by map values (line %d)", i+1)
			}
			key, rest = strings.TrimSpace(l[:j]), l[j+1:]
			if strings.Contains(key, " #") {
				return fm, fmt.Errorf("implicit keys need to be followed by map values (line %d)", i+1)
			}
		}
		if seen[key] {
			return fm, fmt.Errorf("map keys must be unique (line %d)", i+1)
		}
		seen[key] = true
		lastKey = key

		v := strings.TrimSpace(rest)
		lastEmpty = v == "" || strings.HasPrefix(v, "#")
		// Collect continuation lines (indented) for multi-line values.
		j := i + 1
		for j < len(lines) && (strings.TrimSpace(lines[j]) == "" || indentOf(lines[j]) > 0) {
			j++
		}
		cont := lines[i+1 : j]
		title, err := yamlScalar(v, cont, i+1)
		if err != nil {
			return fm, err
		}
		if key == "title" {
			fm.Title = title
		}
		if !lastEmpty {
			i = j - 1
		}
	}
	return fm, nil
}

// yamlScalar validates a value and returns it when it is a string scalar.
func yamlScalar(v string, cont []string, line int) (*string, error) {
	if v == "" || strings.HasPrefix(v, "#") {
		return nil, nil // nested block or null
	}
	all := v + "\n" + strings.Join(cont, "\n")
	switch v[0] {
	case '"', '\'':
		j := scanQuoted(all)
		if j < 0 {
			return nil, fmt.Errorf("missing closing %c quote (line %d)", v[0], line)
		}
		if after := stripComment(all[j:]); after != "" {
			return nil, fmt.Errorf("unexpected content after quoted scalar (line %d)", line)
		}
		inner := foldLines(all[1 : j-1])
		if v[0] == '\'' {
			inner = strings.ReplaceAll(inner, "''", "'")
		} else if u, err := strconv.Unquote(`"` + inner + `"`); err == nil {
			inner = u
		}
		return &inner, nil
	case '[', '{':
		if !flowBalanced(all) {
			return nil, fmt.Errorf("unterminated flow collection (line %d)", line)
		}
		return nil, nil
	case '|', '>':
		var parts []string
		for _, c := range cont {
			parts = append(parts, strings.TrimSpace(c))
		}
		sep := "\n"
		if v[0] == '>' {
			sep = " "
		}
		s := strings.TrimRight(strings.Join(parts, sep), " \n") + "\n"
		return &s, nil
	case '&', '*', '!':
		return nil, nil
	}
	s := stripComment(v)
	for _, c := range cont {
		if t := stripComment(c); t != "" {
			if strings.HasPrefix(t, "- ") || strings.Contains(t, ": ") {
				return nil, fmt.Errorf("unexpected nested content after a scalar value (line %d)", line)
			}
			s += " " + t
		}
	}
	if yamlNullRe.MatchString(s) || yamlBoolRe.MatchString(s) || yamlIntRe.MatchString(s) || yamlFloatRe.MatchString(s) {
		return nil, nil
	}
	return &s, nil
}

func foldLines(s string) string {
	if !strings.Contains(s, "\n") {
		return s
	}
	parts := strings.Split(s, "\n")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	return strings.Join(parts, " ")
}
