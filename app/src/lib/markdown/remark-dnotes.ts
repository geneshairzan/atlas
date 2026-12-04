import type { Root, RootContent, Parent, Text, Link, PhrasingContent } from "mdast";
import type { ContainerDirective, LeafDirective, TextDirective } from "mdast-util-directive";
import { normalizeAdmonitionType } from "./preprocess";
import { parseWikilink } from "./links";

/**
 * mdast transforms:
 * - our container directives (admonition, grid, deflist/dt/dd) -> hName/hProperties
 * - icon shortcodes (:material-x:, :octicons-x:) -> span.dn-icon
 * - attr_list after links/icons: `{ .md-button .md-button--primary }`
 * - wikilinks [[path|label]] -> link with url "wiki:path#hash"
 * - any other directive (accidental `:word` in text) -> restored to its source text
 */

const ICON_RE = /^(material|octicons|fontawesome|simple)-[a-z0-9-]+$/;
const ATTR_RE = /^\{\s*((?:[.#][\w-]+\s*)+)\}/;
const ALLOWED_ATTR_CLASSES = new Set(["md-button", "md-button--primary", "lg", "middle", "twemoji"]);

type AnyDirective = ContainerDirective | LeafDirective | TextDirective;
type Data = { hName?: string; hProperties?: Record<string, unknown>; directiveLabel?: boolean };

const setH = (node: { data?: unknown }, hName: string, hProperties: Record<string, unknown> = {}) => {
  const d = ((node.data as Data) ??= {} as Data) as Data;
  node.data = { ...d, hName, hProperties };
};

const isDirective = (n: RootContent): n is AnyDirective =>
  n.type === "containerDirective" || n.type === "leafDirective" || n.type === "textDirective";

function iconGlyph(name: string): string {
  if (/arrow-right/.test(name)) return "→";
  if (/arrow-left/.test(name)) return "←";
  if (/check/.test(name)) return "✓";
  return "";
}

function sourceSlice(node: { position?: { start: { offset?: number }; end: { offset?: number } } }, src: string): string {
  const s = node.position?.start.offset;
  const e = node.position?.end.offset;
  return s !== undefined && e !== undefined ? src.slice(s, e) : "";
}

function applyAttrList(prev: RootContent | undefined, text: Text): boolean {
  if (!prev || (prev.type !== "link" && !(prev as { data?: Data }).data?.hProperties?.className)) return false;
  const m = text.value.match(ATTR_RE);
  if (!m) return false;
  const classes = m[1].split(/\s+/).filter((c) => c.startsWith(".")).map((c) => c.slice(1)).filter((c) => ALLOWED_ATTR_CLASSES.has(c));
  const data = ((prev as { data?: Data }).data ??= {} as Data) as Data;
  const existing = (data.hProperties?.className as string[] | undefined) ?? [];
  data.hProperties = { ...(data.hProperties ?? {}), className: [...existing, ...classes] };
  text.value = text.value.slice(m[0].length);
  return true;
}

const ICON_TEXT_RE = /:((?:material|octicons|fontawesome|simple)-[a-z0-9-]+):(\{\s*(?:[.#][\w-]+\s*)+\})?/g;

function iconNode(name: string, attr?: string): PhrasingContent {
  const extra = attr
    ? (attr.match(ATTR_RE)?.[1] ?? "").split(/\s+/).filter((c) => c.startsWith(".")).map((c) => c.slice(1)).filter((c) => ALLOWED_ATTR_CLASSES.has(c))
    : [];
  return {
    type: "emphasis", // placeholder node type; rendered via hName
    children: [{ type: "text", value: iconGlyph(name) }],
    data: { hName: "span", hProperties: { className: ["dn-icon", `dn-icon--${name.split("-")[0]}`, ...extra], ariaHidden: "true", dataIcon: name } },
  } as PhrasingContent;
}

/** Split icon shortcodes and wikilinks out of a text node. Returns null when there is nothing to split. */
function splitInline(text: Text, inLink: boolean): PhrasingContent[] | null {
  ICON_TEXT_RE.lastIndex = 0;
  if (!ICON_TEXT_RE.test(text.value) && (inLink || !/\[\[/.test(text.value))) return null;
  ICON_TEXT_RE.lastIndex = 0;
  const out: PhrasingContent[] = [];
  let last = 0;
  for (const m of text.value.matchAll(ICON_TEXT_RE)) {
    if (m.index! > last) out.push({ type: "text", value: text.value.slice(last, m.index) });
    out.push(iconNode(m[1], m[2]));
    last = m.index! + m[0].length;
  }
  if (last < text.value.length) out.push({ type: "text", value: text.value.slice(last) });
  if (inLink) return out;
  return out.flatMap((n) => (n.type === "text" ? splitWikilinks(n) ?? [n] : [n]));
}

function splitWikilinks(text: Text): PhrasingContent[] | null {
  const re = /\[\[([^\]\n]+)\]\]/g;
  if (!re.test(text.value)) return null;
  re.lastIndex = 0;
  const out: PhrasingContent[] = [];
  let last = 0;
  for (const m of text.value.matchAll(re)) {
    if (m.index! > last) out.push({ type: "text", value: text.value.slice(last, m.index) });
    const { path, hash, label } = parseWikilink(m[1]);
    const link: Link = { type: "link", url: `wiki:${path}${hash}`, children: [{ type: "text", value: label ?? path.replace(/\/index$/, "") }] };
    // No explicit label: let the rehype pass swap in the target page title when it is known.
    if (label === null) link.data = { hProperties: { dataAutoLabel: "1" } };
    out.push(link);
    last = m.index! + m[0].length;
  }
  if (last < text.value.length) out.push({ type: "text", value: text.value.slice(last) });
  return out;
}

export function remarkDnotes(options: { source: string }) {
  const src = options.source;
  return (tree: Root) => {
    const walk = (parent: Parent, inLink: boolean) => {
      const kids = parent.children as RootContent[];
      for (let i = 0; i < kids.length; i++) {
        const node = kids[i];
        if (isDirective(node)) {
          const name = node.name;
          if (node.type === "containerDirective" && name === "admonition") {
            const attrs = node.attributes ?? {};
            const type = normalizeAdmonitionType(String(attrs.type ?? "note"));
            const mode = attrs.mode === "open" || attrs.mode === "closed" ? attrs.mode : "static";
            const first = node.children[0] as (RootContent & { data?: Data }) | undefined;
            const hasLabel = !!first && first.type === "paragraph" && !!first.data?.directiveLabel;
            const titleChildren: PhrasingContent[] = hasLabel
              ? ((first as { children: PhrasingContent[] }).children)
              : [{ type: "text", value: type[0].toUpperCase() + type.slice(1) }];
            const body = hasLabel ? node.children.slice(1) : node.children;
            const showTitle = attrs.notitle !== "true";
            const titleNode = {
              type: "paragraph",
              children: titleChildren,
              data: mode === "static"
                ? { hName: "p", hProperties: { className: ["admonition-title"] } }
                : { hName: "summary", hProperties: {} },
            } as unknown as RootContent;
            node.children = [...(showTitle || mode !== "static" ? [titleNode] : []), ...body] as ContainerDirective["children"];
            if (mode === "static") setH(node, "div", { className: ["admonition", type] });
            else setH(node, "details", { className: ["admonition", type], ...(mode === "open" ? { open: true } : {}) });
            walk(node, inLink);
            continue;
          }
          if (node.type === "containerDirective" && name === "grid") { setH(node, "div", { className: ["grid", "cards"] }); walk(node, inLink); continue; }
          if (node.type === "containerDirective" && name === "deflist") { setH(node, "dl"); walk(node, inLink); continue; }
          if (node.type === "containerDirective" && name === "dd") { setH(node, "dd"); walk(node, inLink); continue; }
          if (node.type === "leafDirective" && name === "dt") { setH(node, "dt"); walk(node, inLink); continue; }
          if (node.type === "textDirective" && ICON_RE.test(name) && !node.children.length) {
            setH(node, "span", { className: ["dn-icon", `dn-icon--${name.split("-")[0]}`], ariaHidden: "true", dataIcon: name });
            node.children = [{ type: "text", value: iconGlyph(name) }];
            const next = kids[i + 1];
            if (next?.type === "text" && next.value.startsWith(":")) {
              next.value = next.value.slice(1);
              applyAttrList(node, next);
            }
            continue;
          }
          // Unknown directive: restore the original text.
          const raw = sourceSlice(node, src);
          if (node.type === "textDirective") {
            kids[i] = { type: "text", value: raw || `:${name}` };
          } else if (node.type === "leafDirective") {
            kids[i] = { type: "paragraph", children: [{ type: "text", value: raw || `::${name}` }] };
          } else {
            setH(node, "div");
            walk(node, inLink);
          }
          continue;
        }
        if (node.type === "text") {
          applyAttrList(kids[i - 1], node);
          const parts = splitInline(node, inLink);
          if (parts) { kids.splice(i, 1, ...(parts as RootContent[])); i += parts.length - 1; }
          continue;
        }
        if (node.type === "code" || node.type === "inlineCode" || node.type === "html") continue;
        if ("children" in node) walk(node as Parent, inLink || node.type === "link" || node.type === "linkReference");
      }
      // Merge adjacent text nodes created by restoring directives, and drop empty ones.
      for (let i = kids.length - 1; i >= 0; i--) {
        const n = kids[i];
        if (n.type === "text" && n.value === "") { kids.splice(i, 1); continue; }
        const prev = kids[i - 1];
        if (n.type === "text" && prev?.type === "text") { prev.value += n.value; kids.splice(i, 1); }
      }
    };
    walk(tree, false);
  };
}
