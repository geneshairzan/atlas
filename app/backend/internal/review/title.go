package review

import (
	"encoding/json"
	"regexp"
	"strings"
)

var (
	fmRe = regexp.MustCompile(`^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)`)
	// JavaScript multiline: "." excludes \r, U+2028 and U+2029, and "^"/"$" also break on them.
	h1Re          = regexp.MustCompile(`(?m)(?:^|[\r\x{2028}\x{2029}])#[ \t]+([^\n\r\x{2028}\x{2029}]+?)[ \t]*#*[ \t]*(?:$|[\r\x{2028}\x{2029}])`)
	yamlNonString = regexp.MustCompile(`^(?:~|null|Null|NULL|true|True|TRUE|false|False|FALSE|[-+]?[0-9]+|0o[0-7]+|0x[0-9a-fA-F]+|[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$`)
)

// deriveTitle: frontmatter title, else the first "# H1" outside code fences, else the task_id.
// shortcut: reads only a top-level single-line `title:` and never rejects invalid YAML (Node returns 400
// invalid_frontmatter); use the wiki package's frontmatter and deriveTitle once it lands.
func deriveTitle(content, fallback string) (string, error) {
	body := content
	if m := fmRe.FindStringSubmatchIndex(content); m != nil {
		if t, ok := fmTitle(content[m[2]:m[3]]); ok {
			if t = jsTrim(t); t != "" {
				return cut300(t), nil
			}
		}
		body = content[m[1]:]
	}
	if m := h1Re.FindStringSubmatch(stripFences(body)); m != nil {
		return cut300(jsTrim(m[1])), nil
	}
	return fallback, nil
}

func fmTitle(yaml string) (string, bool) {
	for _, line := range strings.Split(yaml, "\n") {
		v, ok := strings.CutPrefix(strings.TrimRight(line, "\r"), "title:")
		if !ok || (v != "" && v[0] != ' ' && v[0] != '\t') {
			continue
		}
		v = strings.TrimSpace(v)
		switch {
		case strings.HasPrefix(v, `"`):
			var s string
			if i := strings.LastIndex(v, `"`); i > 0 && json.Unmarshal([]byte(v[:i+1]), &s) == nil {
				return s, true
			}
			return "", false
		case strings.HasPrefix(v, "'"):
			if i := strings.LastIndex(v, "'"); i > 0 {
				return strings.ReplaceAll(v[1:i], "''", "'"), true
			}
			return "", false
		}
		if i := strings.Index(v, " #"); i >= 0 {
			v = strings.TrimSpace(v[:i])
		}
		if v == "" || yamlNonString.MatchString(v) || strings.ContainsAny(v[:1], "|>[{&*!") {
			return "", false
		}
		return v, true
	}
	return "", false
}

// stripFences removes ``` or ~~~ fenced blocks like the Node regex /^(```|~~~)[\s\S]*?^\1/gm:
// from a fence at a line start through the next line starting with the same marker; unclosed fences stay.
func stripFences(s string) string {
	var b strings.Builder
	i := 0
	for i < len(s) {
		if i == 0 || s[i-1] == '\n' {
			if mk := s[i:min(i+3, len(s))]; mk == "```" || mk == "~~~" {
				if k := strings.Index(s[i+3:], "\n"+mk); k >= 0 {
					i += 3 + k + 1 + 3
					continue
				}
			}
		}
		b.WriteByte(s[i])
		i++
	}
	return b.String()
}

func cut300(s string) string {
	if r := []rune(s); len(r) > 300 {
		return string(r[:300])
	}
	return s
}
