/**
 * Line-level preprocessor: turns MkDocs-style block syntax into remark-directive containers
 * so the rest of the pipeline is a normal mdast/hast transform.
 *
 * Handled (outside fenced code only):
 * - Admonitions: `!!! type "Title"`, collapsible `??? type` (closed) and `???+ type` (open), 4-space indented body
 * - Grid cards: `<div class="grid cards" markdown>` ... `</div>`
 * - Definition lists: `Term` followed by `:   definition` (4-space continuation)
 * - Abbreviation definitions: `*[ABBR]: Expansion` (removed from the text and returned)
 *
 * Nesting is supported: outer containers get longer colon fences than inner ones.
 */

export const ADMONITION_TYPES = [
  "note", "abstract", "info", "tip", "success", "question", "warning", "failure", "danger", "bug", "example", "quote",
] as const;

const TYPE_ALIASES: Record<string, string> = {
  summary: "abstract", tldr: "abstract", todo: "info", hint: "tip", important: "tip", check: "success", done: "success",
  help: "question", faq: "question", caution: "warning", attention: "warning", fail: "failure", missing: "failure",
  error: "danger", cite: "quote",
};

export function normalizeAdmonitionType(t: string): string {
  const k = t.toLowerCase();
  if ((ADMONITION_TYPES as readonly string[]).includes(k)) return k;
  return TYPE_ALIASES[k] ?? "note";
}

type Block =
  | { kind: "admonition"; type: string; title: string | null; mode: "static" | "open" | "closed"; body: Node[] }
  | { kind: "grid"; body: Node[] }
  | { kind: "deflist"; items: { term: string; defs: Node[][] }[] };
type Node = string | Block;

const FENCE_RE = /^(\s{0,3})(`{3,}|~{3,})/;
const ADMON_RE = /^(!!!|\?\?\?\+?)\s+([A-Za-z][\w-]*)(?:\s+"((?:[^"\\]|\\.)*)")?\s*$/;
const GRID_OPEN_RE = /^<div\s+class="grid cards"\s+markdown(?:="1")?\s*>\s*$/;
const DIV_OPEN_RE = /^<div[\s>]/;
const DIV_CLOSE_RE = /^<\/div>\s*$/;
const DEF_RE = /^:\s{1,3}(\S.*)$/;
const ABBR_RE = /^\*\[([^\]]+)\]:\s*(.+?)\s*$/;

const isBlank = (l: string) => l.trim() === "";
const dedent4 = (l: string) => (l.startsWith("    ") ? l.slice(4) : l.startsWith("\t") ? l.slice(1) : l.trimStart());

/** Indented body following a header line: blank lines or lines indented >= 4. Trailing blanks excluded. */
function takeIndented(lines: string[], start: number): { body: string[]; next: number } {
  let i = start;
  let lastContent = start - 1;
  while (i < lines.length) {
    const l = lines[i];
    if (isBlank(l)) { i++; continue; }
    if (l.startsWith("    ") || l.startsWith("\t")) { lastContent = i; i++; continue; }
    break;
  }
  const body = lines.slice(start, lastContent + 1).map((l) => (isBlank(l) ? "" : dedent4(l)));
  return { body, next: lastContent + 1 };
}

function parse(lines: string[], abbrs: Map<string, string>): Node[] {
  const out: Node[] = [];
  let i = 0;
  let fence: string | null = null;
  while (i < lines.length) {
    const line = lines[i];
    // Fenced code: pass through untouched.
    const fm = line.match(FENCE_RE);
    if (fence) {
      out.push(line);
      if (fm && fm[2][0] === fence[0] && fm[2].length >= fence.length && line.trim() === fm[2]) fence = null;
      i++;
      continue;
    }
    if (fm) { fence = fm[2]; out.push(line); i++; continue; }

    const ab = line.match(ABBR_RE);
    if (ab) { abbrs.set(ab[1].trim(), ab[2]); i++; continue; }

    const am = line.match(ADMON_RE);
    if (am) {
      const { body, next } = takeIndented(lines, i + 1);
      const title = am[3] === undefined ? null : am[3].replace(/\\(.)/g, "$1");
      out.push({
        kind: "admonition",
        type: normalizeAdmonitionType(am[2]),
        title,
        mode: am[1] === "!!!" ? "static" : am[1] === "???+" ? "open" : "closed",
        body: parse(body, abbrs),
      });
      i = next;
      continue;
    }

    if (GRID_OPEN_RE.test(line.trim())) {
      let depth = 1;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const t = lines[j].trim();
        if (DIV_OPEN_RE.test(t)) depth++;
        else if (DIV_CLOSE_RE.test(t)) { depth--; if (depth === 0) break; }
      }
      out.push({ kind: "grid", body: parse(lines.slice(i + 1, j), abbrs) });
      i = j + 1;
      continue;
    }

    // Definition list: term line (not blank, not indented, not a list/heading/table) followed by ":   def".
    if (!isBlank(line) && !/^\s/.test(line) && !/^([#>|*+-]|\d+\.)/.test(line) && i + 1 < lines.length && DEF_RE.test(lines[i + 1])) {
      const items: { term: string; defs: Node[][] }[] = [];
      let j = i;
      while (j < lines.length && !isBlank(lines[j]) && j + 1 < lines.length && DEF_RE.test(lines[j + 1])) {
        const item = { term: lines[j].trim(), defs: [] as Node[][] };
        j++;
        while (j < lines.length) {
          const dm = lines[j].match(DEF_RE);
          if (!dm) break;
          const { body, next } = takeIndented(lines, j + 1);
          item.defs.push(parse([dm[1], ...body], abbrs));
          j = next;
          // allow one blank line between definitions/items
          if (j < lines.length && isBlank(lines[j]) && j + 1 < lines.length && DEF_RE.test(lines[j + 1])) j++;
        }
        items.push(item);
        if (j < lines.length && isBlank(lines[j]) && j + 2 < lines.length && !isBlank(lines[j + 1]) && DEF_RE.test(lines[j + 2])) j++;
      }
      out.push({ kind: "deflist", items });
      i = j;
      continue;
    }

    out.push(line);
    i++;
  }
  return out;
}

function height(n: Node): number {
  if (typeof n === "string") return -1;
  const kids: Node[] = n.kind === "deflist" ? n.items.flatMap((it) => it.defs.flat()) : n.body;
  // deflist: dl(container) > dd(container) => at least one level of nesting
  const inner = Math.max(-1, ...kids.map(height));
  return n.kind === "deflist" ? Math.max(1, inner + 2) : inner + 1;
}

const escLabel = (s: string) => s.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]");

function emit(nodes: Node[], out: string[]) {
  for (const n of nodes) {
    if (typeof n === "string") { out.push(n); continue; }
    const f = ":".repeat(3 + height(n));
    out.push("");
    if (n.kind === "admonition") {
      const label = n.title === null ? "" : `[${escLabel(n.title)}]`;
      const notitle = n.title === "" ? " notitle=true" : "";
      out.push(`${f}admonition${label}{type=${n.type} mode=${n.mode}${notitle}}`);
      emit(n.body, out);
    } else if (n.kind === "grid") {
      out.push(`${f}grid`);
      emit(n.body, out);
    } else {
      out.push(`${f}deflist`);
      for (const it of n.items) {
        out.push(`::dt[${escLabel(it.term)}]`);
        for (const d of it.defs) {
          const df = ":".repeat(3 + Math.max(0, ...d.map(height).map((h) => h + 1)));
          out.push("", `${df}dd`);
          emit(d, out);
          out.push(df, "");
        }
      }
    }
    out.push(f, "");
  }
}

export function preprocess(source: string): { text: string; abbreviations: Map<string, string> } {
  const abbreviations = new Map<string, string>();
  const nodes = parse(source.replace(/\r\n?/g, "\n").split("\n"), abbreviations);
  const out: string[] = [];
  emit(nodes, out);
  return { text: out.join("\n"), abbreviations };
}
