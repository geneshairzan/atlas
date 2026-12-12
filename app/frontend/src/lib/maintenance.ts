/**
 * Scheduled clean-up jobs. Script-safe (no "server-only"): used by scripts/maintenance.ts
 * and scripts/purge-attachments.ts.
 */
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { attachments, changesetOps, changesets } from "@/db/schema";
import { recordAudit } from "./audit";
import { deleteBlob } from "./storage";
import { expiredDeletedWorkspaces, purgeWorkspace, RESTORE_DAYS } from "./workspace-lifecycle";

export type JobReport = { candidates: number; purged: number; dryRun: boolean; lines: string[] };

/**
 * Delete attachments that no live page links (first_linked_at is null), older than `days`,
 * and not referenced by an open (pending / changes requested) changeset. Audited as
 * attachment.purge (system). A blob file is removed only when no row uses it anymore.
 */
export async function purgeUnlinkedAttachments(opts: { days?: number; dryRun?: boolean; now?: Date } = {}): Promise<JobReport> {
  const days = opts.days ?? 7;
  const dryRun = !!opts.dryRun;
  const cutoff = new Date((opts.now ?? new Date()).getTime() - days * 864e5);
  const lines: string[] = [];

  const candidates = await db
    .select()
    .from(attachments)
    .where(and(isNull(attachments.firstLinkedAt), lt(attachments.createdAt, cutoff)));

  let purged = 0;
  for (const a of candidates) {
    const [open] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(changesetOps)
      .innerJoin(changesets, eq(changesets.id, changesetOps.changesetId))
      .where(
        and(
          eq(changesets.workspaceId, a.workspaceId),
          inArray(changesets.status, ["pending", "changes_requested"]),
          sql`${changesetOps.content} like ${`%att:${a.id}%`}`,
        ),
      );
    if ((open?.n ?? 0) > 0) continue;
    if (dryRun) {
      lines.push(`would purge attachment ${a.id} ${a.filename} (workspace ${a.workspaceId})`);
      purged++;
      continue;
    }
    await db.transaction(async (tx) => {
      await tx.delete(attachments).where(eq(attachments.id, a.id));
      await recordAudit(
        {
          workspaceId: a.workspaceId,
          actor: { type: "system", label: "system:purge-attachments" },
          action: "attachment.purge",
          entityType: "attachment",
          entityId: a.id,
          before: { filename: a.filename, mime: a.mime, size: a.size, sha256: a.sha256, created_at: a.createdAt.toISOString() },
          after: null,
        },
        tx,
      );
    });
    const [still] = await db.select({ n: sql<number>`count(*)::int` }).from(attachments).where(eq(attachments.sha256, a.sha256));
    if ((still?.n ?? 0) === 0) await deleteBlob(a.blobKey);
    lines.push(`purged attachment ${a.id} ${a.filename}`);
    purged++;
  }
  return { candidates: candidates.length, purged, dryRun, lines };
}

/** Hard delete workspaces soft-deleted more than RESTORE_DAYS ago. */
export async function purgeExpiredWorkspaces(opts: { dryRun?: boolean; now?: Date } = {}): Promise<JobReport> {
  const dryRun = !!opts.dryRun;
  const expired = await expiredDeletedWorkspaces(opts.now);
  const lines: string[] = [];
  let purged = 0;
  for (const w of expired) {
    if (dryRun) {
      lines.push(`would purge workspace ${w.slug} (deleted ${w.deletedAt?.toISOString()}, over ${RESTORE_DAYS} days)`);
      purged++;
      continue;
    }
    const r = await purgeWorkspace(w.id, { type: "system", label: "system:maintenance" });
    lines.push(`purged workspace ${r.slug}: ${r.attachments} attachment row(s), ${r.blobsDeleted} file(s)`);
    purged++;
  }
  return { candidates: expired.length, purged, dryRun, lines };
}
