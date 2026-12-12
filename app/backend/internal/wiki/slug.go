package wiki

import (
	"regexp"
	"strings"

	"golang.org/x/text/unicode/norm"
)

// ReservedSlugs cannot be workspace slugs (top-level routes or likely to become one).
var ReservedSlugs = setOf("api", "app", "admin", "login", "logout", "signup", "register", "invite", "accept-invite",
	"reset", "reset-password", "forgot-password", "settings", "account", "new", "static", "_next",
	"assets", "public", "healthz", "health", "status", "docs", "help", "about", "explore",
	"workspaces", "w", "u", "user", "users", "review", "reviews", "projects", "favicon.ico", "robots.txt", "sitemap.xml", "ATLAS")

// SystemSegments are first path segments reserved for workspace system pages.
var SystemSegments = setOf("settings", "members", "tokens", "groups", "review", "rfcs", "audit", "search", "history", "overview")

// MaxPathDepth: group + up to 3 folders + page.
const MaxPathDepth = 5

var (
	slugRe       = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`)
	combiningRe  = regexp.MustCompile("[̀-ͯ]")
	nonSlugRe    = regexp.MustCompile(`[^a-z0-9]+`)
	edgeHyphenRe = regexp.MustCompile(`^-+|-+$`)
)

func setOf(xs ...string) map[string]bool {
	m := make(map[string]bool, len(xs))
	for _, x := range xs {
		m[x] = true
	}
	return m
}

// Slugify lowercases, strips accents, keeps a-z0-9 and single hyphens, trimmed to maxLen.
func Slugify(input string, maxLen int) string {
	s := combiningRe.ReplaceAllString(norm.NFKD.String(input), "")
	s = edgeHyphenRe.ReplaceAllString(nonSlugRe.ReplaceAllString(strings.ToLower(s), "-"), "")
	if len(s) > maxLen {
		s = s[:maxLen]
	}
	return strings.TrimRight(s, "-")
}

// ValidateWorkspaceSlug returns an error message or "".
func ValidateWorkspaceSlug(slug string) string {
	if n := jsLen(slug); n < 3 || n > 40 {
		return "Slug must be 3 to 40 characters."
	}
	if !slugRe.MatchString(slug) || strings.Contains(slug, "--") {
		return "Use a-z, 0-9 and single hyphens; start and end with a letter or digit."
	}
	if ReservedSlugs[slug] {
		return "This slug is reserved."
	}
	return ""
}

// ValidatePathSegment checks group and page slugs (1 to 80 chars); returns an error message or "".
func ValidatePathSegment(seg string) string {
	if n := jsLen(seg); n < 1 || n > 80 {
		return "Segment must be 1 to 80 characters."
	}
	if !slugRe.MatchString(seg) {
		return "Use a-z, 0-9 and hyphens."
	}
	return ""
}

func IsSystemSegment(seg string) bool { return SystemSegments[strings.ToLower(seg)] }

// PagePath is a parsed page path; Group nil = root.
type PagePath struct {
	Group *string
	Slug  string
}

// ParsePagePath parses "page", "group/page" or "group/folder/.../page"; nil when invalid.
func ParsePagePath(path string) *PagePath {
	parts := strings.Split(path, "/")
	if len(parts) > MaxPathDepth {
		return nil
	}
	for i, p := range parts {
		if ValidatePathSegment(p) != "" || (i < len(parts)-1 && p == "index") {
			return nil
		}
	}
	if len(parts) == 1 {
		return &PagePath{Slug: parts[0]}
	}
	return &PagePath{Group: &parts[0], Slug: parts[len(parts)-1]}
}
