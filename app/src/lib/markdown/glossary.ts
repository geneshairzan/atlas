import { splitFrontmatter, deriveTitle, fmString } from "./frontmatter";

export type GlossaryTerm = { term: string; tooltip: string; path: string };

/** First paragraph of a Markdown body as plain text (skips headings, admonitions, lists, tables, code). */
export function firstParagraphText(body: string): string {
  const lines = body.split("\n");
  const para: string[] = [];
  let fence = false;
  for (const line of lines) {
    if (/^\s{0,3}(```|~~~)/.test(line)) { fence = !fence; if (para.length) break; continue; }
    if (fence) continue;
    const t = line.trim();
    if (!t) { if (para.length) break; continue; }
    if (!para.length && (/^(#|!!!|\?\?\?|<|\||[-*+] |\d+\. |>|\*\[)/.test(t) || /^\s{4}/.test(line))) continue;
    para.push(t);
  }
  return para
    .join(" ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, "$2")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Glossary term from a page in the `glossary` group.
 * Term: frontmatter `abbr`, else title. Tooltip: `expansion`, else `summary`, else first paragraph.
 */
export function glossaryTermFromPage(path: string, slug: string, content: string): GlossaryTerm | null {
  const { frontmatter, body } = splitFrontmatter(content);
  const term = fmString(frontmatter.abbr)?.trim() || deriveTitle(frontmatter, body, slug);
  const tooltip = fmString(frontmatter.expansion)?.trim() || fmString(frontmatter.summary)?.trim() || firstParagraphText(body);
  if (!term || !tooltip) return null;
  return { term, tooltip: tooltip.length > 300 ? `${tooltip.slice(0, 297)}...` : tooltip, path };
}
