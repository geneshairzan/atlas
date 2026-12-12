import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { splitFrontmatter, deriveTitle } from "@/lib/markdown";
import type { WorkspaceTree, TreePage } from "@/lib/tree";

/**
 * Product documentation at /docs. Markdown lives in src/content/docs; two pages are read from the agent skill
 * so the skill and the site never drift. Pages are prerendered at build time, so the files are not needed at runtime.
 */
export const DOCS_SLUG = "docs";

type Entry = { path: string; file: string };
type Section = { slug: string; name: string; pages: Entry[] };

const ROOT = process.cwd();
const C = (f: string) => path.join(ROOT, "src/content/docs", f);
// Skills live at the repo root (skills/); in the image they are copied to /skills, which is the same relative path from /app.
const SKILL = (f: string) => path.join(ROOT, "../../skills", f);

const HOME: Entry = { path: "index", file: C("index.md") };
const SECTIONS: Section[] = [
  {
    slug: "guide",
    name: "User guide",
    pages: [
      { path: "guide/index", file: C("guide/index.md") },
      { path: "guide/workspaces", file: C("guide/workspaces.md") },
      { path: "guide/reading", file: C("guide/reading.md") },
      { path: "guide/review", file: C("guide/review.md") },
      { path: "guide/rfcs", file: C("guide/rfcs.md") },
      { path: "guide/audit", file: C("guide/audit.md") },
    ],
  },
  {
    slug: "agents",
    name: "Agents",
    pages: [
      { path: "agents/index", file: C("agents/index.md") },
      { path: "agents/wiki-pattern", file: C("agents/wiki-pattern.md") },
      { path: "agents/page-conventions", file: SKILL("atlas-doc-write/reference/page-conventions.md") },
    ],
  },
  {
    slug: "api",
    name: "API",
    pages: [
      { path: "api/index", file: C("api/index.md") },
      { path: "api/agent-reference", file: SKILL("_cli/reference/api.md") },
    ],
  },
  { slug: "operate", name: "Operate", pages: [{ path: "operate/index", file: C("operate/index.md") }] },
  { slug: "changelog", name: "Changelog", pages: [{ path: "changelog/index", file: C("changelog/index.md") }] },
];

export type DocPage = { path: string; title: string; content: string };

let cache: { pages: Map<string, DocPage>; tree: WorkspaceTree; order: string[] } | null = null;

function load() {
  if (cache) return cache;
  const pages = new Map<string, DocPage>();
  const read = (e: Entry): DocPage => {
    const content = readFileSync(e.file, "utf8");
    const { frontmatter, body } = splitFrontmatter(content);
    const page = { path: e.path, title: deriveTitle(frontmatter, body, e.path.split("/").pop()!), content };
    pages.set(e.path, page);
    return page;
  };
  const epoch = new Date(0);
  const node = (p: DocPage): TreePage => ({ id: p.path, path: p.path, slug: p.path.split("/").pop()!, title: p.title, updatedAt: epoch });
  const home = read(HOME);
  const tree: WorkspaceTree = {
    root: { index: node(home), pages: [] },
    groups: SECTIONS.map((s) => {
      const list = s.pages.map(read);
      const index = list.find((p) => p.path === `${s.slug}/index`) ?? null;
      return {
        id: s.slug,
        slug: s.slug,
        name: s.name,
        description: "",
        index: index ? node(index) : null,
        pages: list.filter((p) => p !== index).map(node),
      };
    }),
  };
  const order = [HOME.path, ...SECTIONS.flatMap((s) => s.pages.map((p) => p.path))];
  cache = { pages, tree, order };
  return cache;
}

export const docsTree = () => load().tree;
export const docsOrder = () => load().order;
export const getDocPage = (p: string) => load().pages.get(p) ?? null;

/** URL segments -> doc page path ("" -> index, "guide" -> guide/index). */
export function docPathFromSegments(segments: string[] | undefined): string {
  if (!segments || segments.length === 0) return "index";
  const joined = segments.join("/");
  if (segments.length === 1 && SECTIONS.some((s) => s.slug === joined)) return `${joined}/index`;
  return joined;
}

/** Every URL to prerender. */
export function docsStaticParams(): { path: string[] }[] {
  return docsOrder().map((p) => {
    if (p === "index") return { path: [] };
    if (p.endsWith("/index")) return { path: [p.slice(0, -"/index".length)] };
    return { path: p.split("/") };
  });
}
