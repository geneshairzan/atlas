import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { groups, pages } from "@/db/schema";

export type TreePage = { id: string; path: string; slug: string; title: string; updatedAt: Date };
export type TreeGroup = { id: string; slug: string; name: string; description: string; index: TreePage | null; pages: TreePage[] };
export type WorkspaceTree = { root: { index: TreePage | null; pages: TreePage[] }; groups: TreeGroup[] };

/**
 * Live pages grouped for navigation. The root and group `index` pages are pulled out as landings.
 * Group `pages` is flat and includes nested folder pages (and their `index` landings); see lib/folders for the nested view.
 */
export async function getWorkspaceTree(workspaceId: string): Promise<WorkspaceTree> {
  const [gs, ps] = await Promise.all([
    db.select().from(groups).where(eq(groups.workspaceId, workspaceId)).orderBy(asc(groups.position), asc(groups.name)),
    db
      .select({ id: pages.id, path: pages.path, slug: pages.slug, title: pages.title, groupId: pages.groupId, updatedAt: pages.updatedAt })
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt)))
      .orderBy(asc(pages.title)),
  ]);
  const split = (list: typeof ps, landing: string) => ({
    index: list.find((p) => p.path === landing) ?? null,
    pages: list.filter((p) => p.path !== landing),
  });
  return {
    root: split(ps.filter((p) => !p.groupId), "index"),
    groups: gs.map((g) => ({ id: g.id, slug: g.slug, name: g.name, description: g.description, ...split(ps.filter((p) => p.groupId === g.id), `${g.slug}/index`) })),
  };
}
