import { and, asc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments, members, pages, slugHistory, workspaces, type Workspace } from "@/db/schema";
import { recordAudit, type Actor } from "./audit";
import type { RequestMeta } from "./request";
import { deleteBlob } from "./storage";

/** Soft-deleted workspaces can be restored for this many days, then they are purged. */
export const RESTORE_DAYS = 30;
const DAY_MS = 864e5;

/** Thrown for rule violations; `status` mirrors the HTTP code an API would use. */
export class WorkspaceLifecycleError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
const ApiError = WorkspaceLifecycleError;

export const restorableUntil = (deletedAt: Date) => new Date(deletedAt.getTime() + RESTORE_DAYS * DAY_MS);

export type DeletedWorkspace = {
  id: string;
  name: string;
  slug: string;
  visibility: Workspace["visibility"];
  deletedAt: Date;
  restorableUntil: Date;
  restorable: boolean;
  members: number;
  pages: number;
};

/** Soft-deleted workspaces, oldest deletion first. */
export async function listDeletedWorkspaces(now = new Date()): Promise<DeletedWorkspace[]> {
  const rows = await db
    .select({
      ws: workspaces,
      // Qualified by hand: Drizzle prints outer columns bare, so pages."id" would shadow workspaces."id".
      members: sql<number>`(select count(*)::int from members m where m.workspace_id = workspaces.id)`,
      pages: sql<number>`(select count(*)::int from pages pg where pg.workspace_id = workspaces.id and pg.deleted_at is null)`,
    })
    .from(workspaces)
    .where(isNotNull(workspaces.deletedAt))
    .orderBy(asc(workspaces.deletedAt));
  return rows.map(({ ws, members: m, pages: p }) => {
    const until = restorableUntil(ws.deletedAt!);
    return {
      id: ws.id,
      name: ws.name,
      slug: ws.slug,
      visibility: ws.visibility,
      deletedAt: ws.deletedAt!,
      restorableUntil: until,
      restorable: until > now,
      members: m,
      pages: p,
    };
  });
}

/**
 * Undo a soft delete. Allowed only within RESTORE_DAYS and only if no other live
 * workspace uses the slug (directly or as a redirecting old slug).
 */
export async function restoreWorkspace(workspaceId: string, actor: Actor, meta?: RequestMeta, now = new Date()): Promise<Workspace> {
  return db.transaction(async (tx) => {
    const [ws] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for("update").limit(1);
    if (!ws) throw new ApiError(404, "not_found", "Workspace not found");
    if (!ws.deletedAt) throw new ApiError(409, "not_deleted", "Workspace is not deleted");
    if (restorableUntil(ws.deletedAt) <= now) throw new ApiError(409, "expired", `Restore window of ${RESTORE_DAYS} days has passed`);

    const [taken] = await tx
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(and(eq(workspaces.slug, ws.slug), ne(workspaces.id, ws.id)))
      .limit(1);
    const [redirect] = await tx
      .select({ workspaceId: slugHistory.workspaceId })
      .from(slugHistory)
      .where(and(eq(slugHistory.slug, ws.slug), ne(slugHistory.workspaceId, ws.id)))
      .limit(1);
    if (taken || redirect) throw new ApiError(409, "slug_taken", `Slug '${ws.slug}' is now used by another workspace`);

    const [restored] = await tx.update(workspaces).set({ deletedAt: null }).where(eq(workspaces.id, ws.id)).returning();
    await recordAudit(
      {
        workspaceId: ws.id,
        actor,
        action: "workspace.restore",
        entityType: "workspace",
        entityId: ws.id,
        before: { deletedAt: ws.deletedAt.toISOString() },
        after: { deletedAt: null },
        meta,
      },
      tx,
    );
    return restored;
  });
}

/**
 * Hard delete a soft-deleted workspace: all rows (cascade) and attachment files no other
 * workspace shares. Audit rows are kept; the purge itself is logged with workspaceId null
 * so it stays readable platform-wide.
 */
export async function purgeWorkspace(workspaceId: string, actor: Actor, meta?: RequestMeta): Promise<{ slug: string; attachments: number; blobsDeleted: number }> {
  const result = await db.transaction(async (tx) => {
    const [ws] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for("update").limit(1);
    if (!ws) throw new ApiError(404, "not_found", "Workspace not found");
    if (!ws.deletedAt) throw new ApiError(409, "not_deleted", "Only a deleted workspace can be purged");

    const atts = await tx.select({ sha256: attachments.sha256, blobKey: attachments.blobKey }).from(attachments).where(eq(attachments.workspaceId, ws.id));
    const [counts] = await tx
      .select({
        pages: sql<number>`(select count(*)::int from ${pages} where ${pages.workspaceId} = ${ws.id})`,
        members: sql<number>`(select count(*)::int from ${members} where ${members.workspaceId} = ${ws.id})`,
      })
      .from(workspaces)
      .where(eq(workspaces.id, ws.id));

    // pages before the workspace: pages.group_id must not block the groups cascade.
    await tx.delete(pages).where(eq(pages.workspaceId, ws.id));
    await tx.delete(workspaces).where(eq(workspaces.id, ws.id));

    await recordAudit(
      {
        workspaceId: null,
        actor,
        action: "workspace.purge",
        entityType: "workspace",
        entityId: ws.id,
        before: {
          slug: ws.slug,
          name: ws.name,
          visibility: ws.visibility,
          deletedAt: ws.deletedAt.toISOString(),
          pages: counts?.pages ?? 0,
          members: counts?.members ?? 0,
          attachments: atts.length,
        },
        after: null,
        meta,
      },
      tx,
    );
    return { slug: ws.slug, atts };
  });

  // Files after commit: blobs are content addressed and may be shared with other workspaces.
  let blobsDeleted = 0;
  const shas = [...new Set(result.atts.map((a) => a.sha256))];
  if (shas.length) {
    const stillUsed = new Set(
      (await db.select({ sha256: attachments.sha256 }).from(attachments).where(inArray(attachments.sha256, shas))).map((r) => r.sha256),
    );
    for (const a of result.atts) {
      if (stillUsed.has(a.sha256)) continue;
      stillUsed.add(a.sha256); // delete each blob once
      await deleteBlob(a.blobKey);
      blobsDeleted++;
    }
  }
  return { slug: result.slug, attachments: result.atts.length, blobsDeleted };
}

/** Workspaces soft-deleted longer than RESTORE_DAYS ago. */
export async function expiredDeletedWorkspaces(now = new Date()) {
  return db
    .select({ id: workspaces.id, slug: workspaces.slug, deletedAt: workspaces.deletedAt })
    .from(workspaces)
    .where(and(isNotNull(workspaces.deletedAt), lt(workspaces.deletedAt, new Date(now.getTime() - RESTORE_DAYS * DAY_MS))));
}
