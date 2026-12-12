import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { groups, pages, revisions } from "@/db/schema";
import { authenticateApi, canSeeGroup, handle, iso, json, type SlugParams } from "../../../_lib/http";

export const GET = handle(async (req: Request, { params }: SlugParams) => {
  const { slug } = await params;
  const auth = await authenticateApi(req, slug, "read");
  const wsId = auth.workspace.id;
  const [gs, ps] = await Promise.all([
    db.select().from(groups).where(eq(groups.workspaceId, wsId)).orderBy(asc(groups.position), asc(groups.name)),
    db
      .select({ path: pages.path, slug: pages.slug, title: pages.title, groupId: pages.groupId, revisionId: pages.headRevisionId, number: revisions.number, updatedAt: pages.updatedAt })
      .from(pages)
      .innerJoin(revisions, eq(revisions.id, pages.headRevisionId))
      .where(and(eq(pages.workspaceId, wsId), isNull(pages.deletedAt)))
      .orderBy(asc(pages.path)),
  ]);
  const pageJson = (p: (typeof ps)[number]) => ({
    path: p.path,
    slug: p.slug,
    title: p.title,
    is_index: p.slug === "index",
    revision_id: p.revisionId,
    number: p.number,
    updated_at: iso(p.updatedAt),
  });
  // Token group restriction: hide root and groups outside the token's scope.
  const visibleGroups = gs.filter((g) => canSeeGroup(auth, g.slug));
  return json({
    root: { pages: canSeeGroup(auth, null) ? ps.filter((p) => !p.groupId).map(pageJson) : [] },
    groups: visibleGroups.map((g) => ({ slug: g.slug, name: g.name, description: g.description, pages: ps.filter((p) => p.groupId === g.id).map(pageJson) })),
  });
});
