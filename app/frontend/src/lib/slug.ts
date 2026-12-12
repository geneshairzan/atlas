/** Words that cannot be a workspace slug (they are top-level routes or likely to become one). */
export const RESERVED_SLUGS = new Set([
  "api", "app", "admin", "login", "logout", "signup", "register", "invite", "accept-invite",
  "reset", "reset-password", "forgot-password", "settings", "account", "new", "static", "_next",
  "assets", "public", "healthz", "health", "status", "docs", "help", "about", "explore",
  "workspaces", "w", "u", "user", "users", "review", "reviews", "projects", "favicon.ico", "robots.txt", "sitemap.xml", "ATLAS",
]);

/** Lowercase, transliterate accents, a-z0-9 and single hyphens, trimmed. */
export function slugify(input: string, maxLen = 40): string {
  return input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
    .replace(/-+$/g, "");
}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export function validateWorkspaceSlug(slug: string): string | null {
  if (slug.length < 3 || slug.length > 40) return "Slug must be 3 to 40 characters.";
  if (!SLUG_RE.test(slug) || slug.includes("--")) return "Use a-z, 0-9 and single hyphens; start and end with a letter or digit.";
  if (RESERVED_SLUGS.has(slug)) return "This slug is reserved.";
  return null;
}

/** Group and page slugs: same charset, 1 to 80 chars. `index` is allowed for pages (section landing). */
export function validatePathSegment(seg: string): string | null {
  if (seg.length < 1 || seg.length > 80) return "Segment must be 1 to 80 characters.";
  if (!SLUG_RE.test(seg)) return "Use a-z, 0-9 and hyphens.";
  return null;
}

/** First URL segment after /{owner}/{slug} reserved for system pages (no _/ prefix). */
export const SYSTEM_SEGMENTS = new Set([
  "settings", "members", "tokens", "groups", "review", "rfcs", "audit", "search", "history", "overview",
]);

export const isSystemSegment = (seg: string) => SYSTEM_SEGMENTS.has(seg.toLowerCase());

/** Max segments in a page path: group + up to 3 folders + page ("g/a/b/c/page"). */
export const MAX_PATH_DEPTH = 5;

/**
 * Page path: "page", "group/page" or "group/folder/.../page" (up to MAX_PATH_DEPTH segments).
 * Folders are path prefixes inside a group; "index" is only allowed as the last segment. Returns null if invalid.
 */
export function parsePagePath(path: string): { group: string | null; slug: string } | null {
  const parts = path.split("/");
  if (parts.length > MAX_PATH_DEPTH || parts.some((s) => validatePathSegment(s))) return null;
  if (parts.slice(0, -1).includes("index")) return null;
  return parts.length === 1 ? { group: null, slug: parts[0] } : { group: parts[0], slug: parts[parts.length - 1] };
}
