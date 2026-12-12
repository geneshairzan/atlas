import type { Root, Element, ElementContent, Text, Parent } from "hast";
import { toString } from "hast-util-to-string";
import { visit, SKIP } from "unist-util-visit";
import type { GlossaryTerm } from "./glossary";
import { attachmentUrl, formatBytes, mimeLabel, pagePathToUrl, resolveRelativeLink } from "./links";

export type AttachmentMeta = { filename: string; mime: string; size: number };
export type TocItem = { id: string; text: string; depth: 2 | 3 };

export type RehypeCtx = {
  workspaceSlug: string;
  pagePath: string;
  pageExists?: (path: string) => boolean;
  /** Title of a live page, used as the label of unlabelled wikilinks. */
  pageTitle?: (path: string) => string | undefined;
  attachments?: Map<string, AttachmentMeta>;
  glossary?: GlossaryTerm[];
  urlBase?: string;
  toc: TocItem[];
};

const cls = (el: Element): string[] => {
  const c = el.properties?.className;
  return Array.isArray(c) ? c.map(String) : c ? String(c).split(" ") : [];
};
const addCls = (el: Element, ...c: string[]) => { el.properties = { ...el.properties, className: [...cls(el), ...c] }; };

const UUID_RE = /^att:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Rewrites att:, wiki: and relative .md links; marks broken links; external rel; lazy images. */
export function rehypeLinks(ctx: RehypeCtx) {
  return (tree: Root) => {
    visit(tree, "element", (el: Element) => {
      if (el.tagName === "img") {
        const src = String(el.properties?.src ?? "");
        const m = src.match(UUID_RE);
        if (m) el.properties = { ...el.properties, src: attachmentUrl(ctx.workspaceSlug, m[1].toLowerCase()) };
        el.properties = { ...el.properties, loading: "lazy" };
        return;
      }
      if (el.tagName !== "a") return;
      const href = String(el.properties?.href ?? "");
      if (!href) return;
      const att = href.match(UUID_RE);
      if (att) {
        const id = att[1].toLowerCase();
        const meta = ctx.attachments?.get(id);
        el.properties = { ...el.properties, href: attachmentUrl(ctx.workspaceSlug, id) };
        addCls(el, "dn-file");
        const label = toString(el).trim();
        if (meta) {
          if (!label || label === href) el.children = [{ type: "text", value: meta.filename }];
          el.children = [
            { type: "element", tagName: "span", properties: { className: ["dn-file__icon"], ariaHidden: "true" }, children: [] },
            ...el.children,
            { type: "element", tagName: "span", properties: { className: ["dn-file__meta"] }, children: [{ type: "text", value: `${mimeLabel(meta.mime, meta.filename)} · ${formatBytes(meta.size)}` }] },
          ];
          el.properties.title = meta.filename;
        } else {
          addCls(el, "dn-broken");
          el.properties.title = "Attachment not found";
        }
        return;
      }
      if (href.startsWith("wiki:")) {
        const rest = href.slice(5);
        const hi = rest.indexOf("#");
        const path = hi >= 0 ? rest.slice(0, hi) : rest;
        const hash = hi >= 0 ? rest.slice(hi) : "";
        el.properties = { ...el.properties, href: pagePathToUrl(ctx.workspaceSlug, path, hash, ctx.urlBase) };
        addCls(el, "dn-wikilink");
        if (el.properties.dataAutoLabel) {
          delete el.properties.dataAutoLabel;
          const t = ctx.pageTitle?.(path) ?? ctx.pageTitle?.(`${path}/index`);
          if (t) el.children = [{ type: "text", value: t }];
        }
        if (ctx.pageExists && !ctx.pageExists(path)) { addCls(el, "dn-broken"); el.properties.title = `Missing page: ${path}`; }
        return;
      }
      const rel = resolveRelativeLink(href, ctx.pagePath);
      if (rel) {
        el.properties = { ...el.properties, href: pagePathToUrl(ctx.workspaceSlug, rel.path, rel.hash, ctx.urlBase) };
        if (ctx.pageExists && !ctx.pageExists(rel.path)) { addCls(el, "dn-broken"); el.properties.title = `Missing page: ${rel.path}`; }
        return;
      }
      if (/^https?:\/\//i.test(href)) el.properties = { ...el.properties, rel: ["noopener", "noreferrer"] };
    });
  };
}

/** Heading permalinks ("#" link, Material style) and TOC collection (h2, h3). Run after rehype-slug. */
export function rehypeHeadings(ctx: RehypeCtx) {
  return (tree: Root) => {
    visit(tree, "element", (el: Element) => {
      if (!/^h[1-6]$/.test(el.tagName)) return;
      const id = el.properties?.id ? String(el.properties.id) : null;
      if (!id) return;
      const depth = Number(el.tagName[1]);
      if (id === "footnote-label" || cls(el).includes("sr-only")) return SKIP;
      if (depth === 2 || depth === 3) ctx.toc.push({ id, text: toString(el).trim(), depth });
      if (depth > 1)
        el.children.push({
          type: "element",
          tagName: "a",
          properties: { className: ["headerlink"], href: `#${id}`, title: "Permanent link", ariaLabel: "Permanent link" },
          children: [{ type: "text", value: "#" }],
        });
      return SKIP;
    });
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SKIP_TAGS = new Set(["a", "code", "pre", "abbr", "h1", "h2", "h3", "h4", "h5", "h6", "summary", "script", "style"]);

/**
 * Glossary tooltips: wrap the first mention of each term in <abbr title="...">.
 * All-caps terms (abbreviations) match case-sensitively; others case-insensitively. Whole words only.
 * Skips the term's own page, links, code, headings.
 */
export function rehypeGlossary(ctx: RehypeCtx) {
  return (tree: Root) => {
    const terms = (ctx.glossary ?? [])
      .filter((t) => t.path !== ctx.pagePath && t.term.trim().length > 1)
      .sort((a, b) => b.term.length - a.term.length);
    if (!terms.length) return;
    const pending = new Map(terms.map((t) => [t.term, t]));
    const reFor = (t: GlossaryTerm) =>
      new RegExp(`(^|[^\\p{L}\\p{N}_])(${escapeRe(t.term)})(?=$|[^\\p{L}\\p{N}_])`, t.term === t.term.toUpperCase() ? "u" : "iu");

    const walk = (parent: Parent) => {
      for (let i = 0; i < parent.children.length && pending.size; i++) {
        const node = parent.children[i] as ElementContent;
        if (node.type === "element") {
          if (SKIP_TAGS.has(node.tagName) || cls(node).includes("admonition-title")) continue;
          walk(node);
          continue;
        }
        if (node.type !== "text") continue;
        const text = node as Text;
        let best: { idx: number; len: number; t: GlossaryTerm } | null = null;
        for (const t of pending.values()) {
          const m = text.value.match(reFor(t));
          if (!m || m.index === undefined) continue;
          const idx = m.index + m[1].length;
          if (!best || idx < best.idx || (idx === best.idx && m[2].length > best.len)) best = { idx, len: m[2].length, t };
        }
        if (!best) continue;
        pending.delete(best.t.term);
        const before = text.value.slice(0, best.idx);
        const word = text.value.slice(best.idx, best.idx + best.len);
        const after = text.value.slice(best.idx + best.len);
        const abbr: Element = { type: "element", tagName: "abbr", properties: { title: best.t.tooltip, className: ["dn-term"] }, children: [{ type: "text", value: word }] };
        const repl: ElementContent[] = [];
        if (before) repl.push({ type: "text", value: before });
        repl.push(abbr);
        if (after) repl.push({ type: "text", value: after });
        parent.children.splice(i, 1, ...repl);
        i += repl.length - (after ? 2 : 1); // continue scanning the remainder text node
      }
    };
    walk(tree);
  };
}
