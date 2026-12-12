import type { TreePage } from "@/lib/tree";
import { humanizeSlug } from "@/lib/markdown/frontmatter";

/** A folder inside a group: a path prefix such as "technology/ai-skill". Its landing page is "{prefix}/index". */
export type FolderNode = { slug: string; prefix: string; title: string; index: TreePage | null; pages: TreePage[]; folders: FolderNode[] };

/**
 * Nest a group's flat page list by path prefix. `pages` must not include the group landing ("{group}/index").
 * Folders come first (sorted by title), then pages (in the order given).
 */
export function buildFolders(prefix: string, pages: TreePage[]): FolderNode {
  const slug = prefix.slice(prefix.lastIndexOf("/") + 1);
  const direct: TreePage[] = [];
  const nested = new Map<string, TreePage[]>();
  let index: TreePage | null = null;
  for (const p of pages) {
    const rest = p.path.slice(prefix.length + 1).split("/");
    if (rest.length === 1) {
      if (rest[0] === "index") index = p;
      else direct.push(p);
    } else {
      const list = nested.get(rest[0]) ?? [];
      list.push(p);
      nested.set(rest[0], list);
    }
  }
  const folders = [...nested].map(([s, list]) => buildFolders(`${prefix}/${s}`, list)).sort((a, b) => a.title.localeCompare(b.title));
  return { slug, prefix, title: index?.title ?? humanizeSlug(slug), index, pages: direct, folders };
}

/** Find the folder for a prefix inside a group's folder tree. */
export function findFolder(root: FolderNode, prefix: string): FolderNode | null {
  if (root.prefix === prefix) return root;
  for (const f of root.folders) if (prefix === f.prefix || prefix.startsWith(`${f.prefix}/`)) return findFolder(f, prefix);
  return null;
}

/** Reading order inside a folder tree (nav order): subfolders (landing, then contents), then pages. Root landing excluded. */
export function folderOrder(root: FolderNode): { path: string; title: string }[] {
  const out: { path: string; title: string }[] = [];
  const walk = (f: FolderNode) => {
    for (const sub of f.folders) {
      out.push({ path: `${sub.prefix}/index`, title: sub.title });
      walk(sub);
    }
    for (const p of f.pages) out.push({ path: p.path, title: p.title });
  };
  walk(root);
  return out;
}

/** Every folder prefix under a group's folder tree (excluding the group itself). */
export function folderPrefixes(root: FolderNode): string[] {
  return root.folders.flatMap((f) => [f.prefix, ...folderPrefixes(f)]);
}
