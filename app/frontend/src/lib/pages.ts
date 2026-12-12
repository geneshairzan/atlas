import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { pages, revisions, type Page, type Revision } from "@/db/schema";

/** Live page at `path` with its head revision, or null. */
export async function getLivePage(workspaceId: string, path: string): Promise<{ page: Page; revision: Revision } | null> {
  const rows = await db
    .select({ page: pages, revision: revisions })
    .from(pages)
    .innerJoin(revisions, eq(revisions.id, pages.headRevisionId))
    .where(and(eq(pages.workspaceId, workspaceId), eq(pages.path, path), isNull(pages.deletedAt)))
    .limit(1);
  return rows[0] ?? null;
}
