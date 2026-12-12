import { parse as parseYaml } from "yaml";
import { ApiError } from "@/lib/access";

export const MAX_CONTENT_CHARS = 500_000;

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** Split YAML frontmatter from the body. Throws ApiError 400 when the YAML is invalid or not a mapping. */
export function splitFrontmatter(content: string, path?: string): { data: Record<string, unknown>; body: string } {
  const m = FM_RE.exec(content);
  if (!m) return { data: {}, body: content };
  let data: unknown;
  try {
    data = parseYaml(m[1]);
  } catch (e) {
    throw new ApiError(400, "invalid_frontmatter", `Invalid frontmatter${path ? ` in '${path}'` : ""}: ${(e as Error).message}`, { path });
  }
  if (data == null) data = {};
  if (typeof data !== "object" || Array.isArray(data))
    throw new ApiError(400, "invalid_frontmatter", `Frontmatter must be a YAML mapping${path ? ` in '${path}'` : ""}`, { path });
  return { data: data as Record<string, unknown>, body: content.slice(m[0].length) };
}

export const humanizeSlug = (slug: string) => {
  const s = slug.replace(/-+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : slug;
};

/** Title: frontmatter `title`, else first `# H1` outside code fences, else fallback (humanized slug). */
export function deriveTitle(content: string, slug: string, fallback?: string, path?: string): string {
  const { data, body } = splitFrontmatter(content, path);
  if (typeof data.title === "string" && data.title.trim()) return data.title.trim().slice(0, 300);
  const noFences = body.replace(/^(```|~~~)[\s\S]*?^\1/gm, "");
  const h1 = /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(noFences);
  if (h1) return h1[1].trim().slice(0, 300);
  return fallback ?? humanizeSlug(slug);
}

const ATT_RE = /att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/** Attachment ids referenced as `att:<uuid>`. */
export function attachmentRefs(content: string): string[] {
  return [...new Set([...content.matchAll(ATT_RE)].map((m) => m[1].toLowerCase()))];
}
