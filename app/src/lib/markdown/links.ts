/**
 * Link helpers shared by the renderer, backlinks and nav.
 * Page path: "slug" (root) or "group/slug". URL: /{ws} for root index, /{ws}/{group} for group index.
 */

export function pagePathToUrl(ws: string, path: string, hash = "", base = "/w"): string {
  const frag = hash ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
  if (path === "index" || path === "") return `${base}/${ws}${frag}`;
  if (path.endsWith("/index")) return `${base}/${ws}/${path.slice(0, -"/index".length)}${frag}`;
  return `${base}/${ws}/${path}${frag}`;
}

/** GitHub-style workspace URLs: /{owner}/{slug}. Falls back to legacy /w/{slug} when owner is unknown. */
export const workspaceUrl = (owner: string | null | undefined, slug: string) =>
  owner ? `/${owner}/${slug}` : `/w/${slug}`;

export const workspacePageUrl = (owner: string | null | undefined, slug: string, path: string, hash = "") =>
  pagePathToUrl(slug, path, hash, owner ? `/${owner}` : "/w");

export const workspaceSystemUrl = (owner: string | null | undefined, slug: string, rest = "") =>
  `${workspaceUrl(owner, slug)}${rest ? `/${rest}` : ""}`;

/** Directory of a page path: "" for root pages, "group" for group pages. */
export const pageDir = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/**
 * Resolve a relative Markdown link (e.g. "../products/athena.md#x", "index.md", "glossary/") against the current page.
 * Returns the target page path ("group/slug" or "slug") and hash, or null when it is not an internal page link.
 */
export function resolveRelativeLink(href: string, fromPath: string): { path: string; hash: string } | null {
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//") || href.startsWith("/") || href.startsWith("#")) return null;
  const hashIdx = href.indexOf("#");
  const raw = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
  const hash = hashIdx >= 0 ? href.slice(hashIdx) : "";
  let target = raw.split("?")[0];
  if (!target) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(target); } catch { decoded = target; }
  target = decoded;
  const isDir = target.endsWith("/");
  if (!isDir && !target.endsWith(".md")) return null; // only .md and directory links are page links
  const parts = (pageDir(fromPath) ? pageDir(fromPath).split("/") : []);
  for (const seg of target.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { parts.pop(); continue; }
    parts.push(seg);
  }
  if (isDir) parts.push("index");
  else parts[parts.length - 1] = parts[parts.length - 1].replace(/\.md$/, "");
  if (!parts.length) return null;
  // ATLAS has one group level; deeper paths keep only the last two segments (LOCALWIKI "knowledge/glossary/x" -> "glossary/x").
  const path = parts.length > 2 ? parts.slice(-2).join("/") : parts.join("/");
  return { path: path === "" ? "index" : path, hash };
}

/** Parse a wikilink body "path|label" or "path#frag|label". */
export function parseWikilink(body: string): { path: string; hash: string; label: string | null } {
  const [target, ...rest] = body.split("|");
  const label = rest.length ? rest.join("|").trim() : null;
  const t = target.trim().replace(/\.md$/, "").replace(/^\/+/, "");
  const hi = t.indexOf("#");
  const path = (hi >= 0 ? t.slice(0, hi) : t).replace(/\/$/, "/index") || "index";
  return { path, hash: hi >= 0 ? t.slice(hi) : "", label };
}

/**
 * Outgoing page links in raw Markdown (relative .md links and wikilinks). Cheap, regex-based: for backlinks.
 * Returns target page paths (deduplicated).
 */
export function extractPageLinks(content: string, fromPath: string): string[] {
  const out = new Set<string>();
  for (const m of content.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    const r = resolveRelativeLink(m[1], fromPath);
    if (r) out.add(r.path);
  }
  for (const m of content.matchAll(/\[\[([^\]\n]+)\]\]/g)) out.add(parseWikilink(m[1]).path);
  return [...out];
}

export const ATT_RE = /att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/** Attachment ids referenced as att:<uuid>. */
export function extractAttachmentIds(content: string): string[] {
  return [...new Set([...content.matchAll(ATT_RE)].map((m) => m[1].toLowerCase()))];
}

export const attachmentUrl = (ws: string, id: string) => `/api/v1/w/${encodeURIComponent(ws)}/attachments/${id}/raw`;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function mimeLabel(mime: string, filename: string): string {
  const ext = filename.includes(".") ? filename.split(".").pop()!.toUpperCase() : "";
  if (ext && ext.length <= 5) return ext;
  return mime.split("/").pop()?.toUpperCase() ?? "FILE";
}
