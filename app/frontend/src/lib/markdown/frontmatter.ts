import { parse as parseYaml } from "yaml";

export type Frontmatter = Record<string, unknown>;

const FM_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Split YAML frontmatter from the body. Invalid YAML: frontmatter is {} and the block is still stripped. */
export function splitFrontmatter(source: string): { frontmatter: Frontmatter; body: string } {
  const m = source.match(FM_RE);
  if (!m) return { frontmatter: {}, body: source };
  let fm: Frontmatter = {};
  try {
    const parsed = parseYaml(m[1]);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fm = parsed as Frontmatter;
  } catch {
    fm = {};
  }
  return { frontmatter: fm, body: source.slice(m[0].length) };
}

export const humanizeSlug = (slug: string) => {
  const s = slug.replace(/-/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : slug;
};

/** Title rule (ARCHITECTURE Section 4): frontmatter title, else first `# H1`, else humanized slug. */
export function deriveTitle(frontmatter: Frontmatter, body: string, slug: string): string {
  if (typeof frontmatter.title === "string" && frontmatter.title.trim()) return frontmatter.title.trim();
  let fence = false;
  for (const line of body.split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const h = line.match(/^#\s+(.+?)\s*#*\s*$/);
    if (h) return h[1].replace(/[*_`]/g, "").trim();
  }
  return humanizeSlug(slug);
}

/** Frontmatter value as a list of strings (accepts array or comma string). */
export function fmList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x)).filter(Boolean);
  if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
  return [];
}

export function fmString(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "string" || typeof v === "number") return String(v);
  return null;
}
