import "server-only";
import { and, count, desc, eq, exists, like, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, changesetOps, changesets, users, type Changeset, type Workspace } from "@/db/schema";
import { previewChangeset, type FileChange } from "@/lib/changesets";
import { renderMarkdown } from "@/lib/markdown";
import { fileDiff, similarity, type FileDiff } from "@/lib/diff";
import type { ChangesetStatus, FileKind } from "./labels";

export type ChangesetMeta = {
  changeset: Changeset;
  authorLabel: string;
  authorKind: "token" | "user" | "system";
  /** User who created the writing token (self-approval check). */
  tokenOwnerId: string | null;
  decidedByLabel: string | null;
};

export type FileView = {
  seq: number;
  kind: FileKind;
  path: string | null;
  newPath: string | null;
  group: string | null;
  summary: string | null;
  stale: boolean;
  similarity: number | null;
  diff: FileDiff | null;
  previewHtml: string | null;
};

export async function loadChangeset(workspaceId: string, number: number): Promise<ChangesetMeta | null> {
  const rows = await db
    .select({
      changeset: changesets,
      tokenName: apiTokens.name,
      tokenOwnerId: apiTokens.createdBy,
      authorEmail: users.email,
      authorName: users.name,
    })
    .from(changesets)
    .leftJoin(apiTokens, eq(apiTokens.id, changesets.authorTokenId))
    .leftJoin(users, eq(users.id, changesets.authorUserId))
    .where(and(eq(changesets.workspaceId, workspaceId), eq(changesets.number, number)))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  let decidedByLabel: string | null = null;
  if (r.changeset.decidedBy) {
    const [d] = await db.select({ email: users.email }).from(users).where(eq(users.id, r.changeset.decidedBy)).limit(1);
    decidedByLabel = d?.email ?? null;
  }
  const authorKind = r.changeset.authorType;
  const authorLabel =
    authorKind === "token" ? `token:${r.tokenName ?? "revoked"}` : authorKind === "user" ? (r.authorEmail ?? "deleted user") : "system";
  return { changeset: r.changeset, authorLabel, authorKind, tokenOwnerId: r.tokenOwnerId ?? null, decidedByLabel };
}

/** Diff every file, plus a rendered preview of the new content for page files. */
export async function buildFileViews(changesetId: string, ws: Workspace): Promise<FileView[]> {
  const changes: FileChange[] = await previewChangeset(changesetId);
  return Promise.all(
    changes.map(async (c): Promise<FileView> => {
      const isPage = c.kind !== "group";
      let previewHtml: string | null = null;
      if (isPage && c.newContent != null) {
        try {
          const pagePath = c.newPath ?? c.path ?? "index";
          const rendered = renderMarkdown(c.newContent, { workspaceSlug: ws.slug, pagePath });
          previewHtml = rendered.html;
        } catch {
          previewHtml = null;
        }
      }
      return {
        seq: c.seq,
        kind: c.kind,
        path: c.path,
        newPath: c.newPath,
        group: c.group,
        summary: c.summary ?? null,
        stale: c.stale,
        similarity: c.kind === "moved" ? similarity(c.oldContent, c.newContent) : null,
        diff: isPage ? fileDiff(c.oldContent, c.newContent) : null,
        previewHtml,
      };
    }),
  );
}

export type QueueRow = {
  id: string;
  number: number;
  message: string;
  status: ChangesetStatus;
  authorLabel: string;
  createdAt: Date;
  decidedAt: Date | null;
  opCount: number;
};

/** Filter on group: "" = root pages, otherwise group slug. */
function groupFilter(group: string | null) {
  if (group === null) return undefined;
  const opMatch =
    group === ""
      ? or(
          and(sql`${changesetOps.path} is not null`, sql`position('/' in ${changesetOps.path}) = 0`),
          and(sql`${changesetOps.newPath} is not null`, sql`position('/' in ${changesetOps.newPath}) = 0`),
        )
      : or(
          like(changesetOps.path, `${group}/%`),
          like(changesetOps.newPath, `${group}/%`),
          eq(changesetOps.groupSlug, group),
        );
  return exists(
    db.select({ one: sql`1` }).from(changesetOps).where(and(eq(changesetOps.changesetId, changesets.id), opMatch)),
  );
}

export async function listQueue(
  workspaceId: string,
  status: ChangesetStatus,
  group: string | null,
  page: number,
  pageSize = 30,
): Promise<{ rows: QueueRow[]; total: number }> {
  const where = and(eq(changesets.workspaceId, workspaceId), eq(changesets.status, status), groupFilter(group));
  const opCount = db
    .select({ changesetId: changesetOps.changesetId, n: count().as("n") })
    .from(changesetOps)
    .groupBy(changesetOps.changesetId)
    .as("op_count");
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: changesets.id,
        number: changesets.number,
        message: changesets.message,
        status: changesets.status,
        authorType: changesets.authorType,
        tokenName: apiTokens.name,
        authorEmail: users.email,
        createdAt: changesets.createdAt,
        decidedAt: changesets.decidedAt,
        opCount: opCount.n,
      })
      .from(changesets)
      .leftJoin(apiTokens, eq(apiTokens.id, changesets.authorTokenId))
      .leftJoin(users, eq(users.id, changesets.authorUserId))
      .leftJoin(opCount, eq(opCount.changesetId, changesets.id))
      .where(where)
      .orderBy(status === "pending" ? changesets.number : desc(changesets.number))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ total: count() }).from(changesets).where(where),
  ]);
  return {
    total,
    rows: rows.map((r) => ({
      id: r.id,
      number: r.number,
      message: r.message,
      status: r.status,
      authorLabel: r.authorType === "token" ? `token:${r.tokenName ?? "revoked"}` : r.authorType === "user" ? (r.authorEmail ?? "deleted user") : "system",
      createdAt: r.createdAt,
      decidedAt: r.decidedAt,
      opCount: Number(r.opCount ?? 0),
    })),
  };
}

export async function queueCounts(workspaceId: string, group: string | null): Promise<Record<ChangesetStatus, number>> {
  const rows = await db
    .select({ status: changesets.status, n: count() })
    .from(changesets)
    .where(and(eq(changesets.workspaceId, workspaceId), groupFilter(group)))
    .groupBy(changesets.status);
  const out: Record<ChangesetStatus, number> = { pending: 0, changes_requested: 0, applied: 0, rejected: 0 };
  for (const r of rows) out[r.status] = r.n;
  return out;
}
