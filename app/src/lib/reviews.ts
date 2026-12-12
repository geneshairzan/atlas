import "server-only";
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  reviewComments,
  reviewDecisions,
  reviewDocuments,
  reviewRevisions,
  reviewProjects,
  reviewStatusEnum,
  type ReviewDocument,
  type ReviewProject,
  type User,
} from "@/db/schema";
import { ApiError } from "@/lib/access";
import { getReviewRole, reviewRoleAtLeast } from "@/lib/review-projects";
import { recordAudit, type Actor } from "@/lib/audit";
import { deriveTitle } from "@/lib/changesets/content";
import type { RequestMeta } from "@/lib/request";

/**
 * ATLAS Review: agents submit a task, plan or RFC as Markdown; a human approves, rejects or requests changes.
 * Scoped to a review project, not a document workspace. Audit rows carry workspace_id null and the project slug.
 * Ported from wreview. Rules kept: revisions are immutable, a decision binds to one revision,
 * a new revision returns the document to "submitted", only signed-in reviewers decide.
 */

export const REVIEW_STATUSES = reviewStatusEnum.enumValues;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const MAX_REVIEW_CHARS = 1 << 20;
const MAX_NOTE = 10_000;

const SubmitSchema = z.object({
  // "settings" is the project settings page at /review/{project}/settings.
  task_id: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/, "task_id must match [A-Za-z0-9._:-]{1,128}").refine((t) => t !== "settings", "task_id 'settings' is reserved"),
  kind: z.enum(["task", "rfc"]).default("task"),
  rfc_no: z.number().int().positive().nullish(),
  content: z
    .string()
    .refine((s) => s.trim() !== "", "content is required")
    .refine((s) => s.length <= MAX_REVIEW_CHARS, "content exceeds 1 MiB")
    .refine((s) => !s.includes("\0"), "content must not contain NUL bytes"),
});
export type SubmitReviewInput = z.input<typeof SubmitSchema>;

export const formatRfc = (n: number | null) => (n == null ? null : `RFC-${String(n).padStart(4, "0")}`);
export const projectPath = (slug: string) => `/review/${slug}`;
export const reviewPath = (slug: string, taskId: string) => `${projectPath(slug)}/${encodeURIComponent(taskId)}`;

/** Upsert by task_id. Same content again changes nothing (retries are safe without an idempotency table). */
export async function submitReview(p: ReviewProject, actor: Actor, input: unknown, meta?: RequestMeta) {
  const parsed = SubmitSchema.safeParse(input);
  if (!parsed.success) throw new ApiError(400, "invalid", parsed.error.issues.map((i) => i.message).join("; "));
  const rq = parsed.data;
  const author = { authorType: actor.type, authorId: actor.id ?? null, authorLabel: actor.label };
  try {
    return await db.transaction(async (tx) => {
      const [doc] = await tx
        .select()
        .from(reviewDocuments)
        .where(and(eq(reviewDocuments.projectId, p.id), eq(reviewDocuments.taskId, rq.task_id)))
        .for("update")
        .limit(1);

      if (!doc) {
        let rfcNo = rq.rfc_no ?? null;
        if (rq.kind === "rfc") {
          if (rq.rfc_no != null) throw new ApiError(400, "invalid", "rfc_no is allocated by the server for kind rfc");
          const [w] = await tx.update(reviewProjects).set({ rfcSeq: sql`${reviewProjects.rfcSeq} + 1` }).where(eq(reviewProjects.id, p.id)).returning({ n: reviewProjects.rfcSeq });
          rfcNo = w.n;
        }
        const [created] = await tx
          .insert(reviewDocuments)
          .values({ projectId: p.id, taskId: rq.task_id, kind: rq.kind, rfcNo, title: deriveTitle(rq.content, rq.task_id, rq.task_id) })
          .returning();
        await tx.insert(reviewRevisions).values({ documentId: created.id, rev: 1, content: rq.content, ...author });
        await recordAudit({ workspaceId: null, actor, action: "review.submit", entityType: "review", entityId: created.id, after: { project: p.slug, task_id: rq.task_id, kind: rq.kind, rfc_no: rfcNo, revision: 1 }, meta }, tx);
        return { doc: created, created: true, revisionCreated: true };
      }

      if (rq.kind !== doc.kind) throw new ApiError(400, "invalid", "kind cannot change after creation");
      if (doc.kind === "rfc" && rq.rfc_no != null && rq.rfc_no !== doc.rfcNo) throw new ApiError(400, "invalid", "rfc_no of an rfc cannot be changed");
      const [cur] = await tx
        .select({ content: reviewRevisions.content })
        .from(reviewRevisions)
        .where(and(eq(reviewRevisions.documentId, doc.id), eq(reviewRevisions.rev, doc.currentRev)));
      if (cur.content === rq.content) {
        // No-op resubmit: status kept; only a changed task reference is saved.
        if (doc.kind === "task" && rq.rfc_no != null && rq.rfc_no !== doc.rfcNo) {
          const [u] = await tx.update(reviewDocuments).set({ rfcNo: rq.rfc_no }).where(eq(reviewDocuments.id, doc.id)).returning();
          return { doc: u, created: false, revisionCreated: false };
        }
        return { doc, created: false, revisionCreated: false };
      }
      const rev = doc.currentRev + 1;
      await tx.insert(reviewRevisions).values({ documentId: doc.id, rev, content: rq.content, ...author });
      const [u] = await tx
        .update(reviewDocuments)
        .set({
          currentRev: rev,
          status: "submitted",
          rfcNo: doc.kind === "task" && rq.rfc_no != null ? rq.rfc_no : doc.rfcNo,
          title: deriveTitle(rq.content, rq.task_id, rq.task_id),
          updatedAt: new Date(),
        })
        .where(eq(reviewDocuments.id, doc.id))
        .returning();
      await recordAudit({ workspaceId: null, actor, action: "review.revise", entityType: "review", entityId: doc.id, before: { revision: doc.currentRev, status: doc.status }, after: { project: p.slug, revision: rev, status: "submitted" }, meta }, tx);
      return { doc: u, created: false, revisionCreated: true };
    });
  } catch (e) {
    // Two first submits of the same task_id at once.
    if ((e as { code?: string })?.code === "23505" || (e as { cause?: { code?: string } })?.cause?.code === "23505")
      throw new ApiError(409, "conflict", "Concurrent write, retry");
    throw e;
  }
}

export type ReviewView = Awaited<ReturnType<typeof loadReview>>;

/** One document with current content, latest decision, comments; full adds decision history and every revision. */
export async function loadReview(projectId: string, key: { taskId: string } | { rfcNo: number } | { id: string }, full = false) {
  const cond: SQL =
    "taskId" in key
      ? eq(reviewDocuments.taskId, key.taskId)
      : "rfcNo" in key
        ? and(eq(reviewDocuments.kind, "rfc"), eq(reviewDocuments.rfcNo, key.rfcNo))!
        : eq(reviewDocuments.id, key.id);
  const [doc] = await db.select().from(reviewDocuments).where(and(eq(reviewDocuments.projectId, projectId), cond)).limit(1);
  if (!doc) return null;
  const [decisions, comments, revisions] = await Promise.all([
    db.select().from(reviewDecisions).where(eq(reviewDecisions.documentId, doc.id)).orderBy(asc(reviewDecisions.id)),
    db.select().from(reviewComments).where(eq(reviewComments.documentId, doc.id)).orderBy(asc(reviewComments.id)),
    db
      .select()
      .from(reviewRevisions)
      .where(full ? eq(reviewRevisions.documentId, doc.id) : and(eq(reviewRevisions.documentId, doc.id), eq(reviewRevisions.rev, doc.currentRev)))
      .orderBy(asc(reviewRevisions.rev)),
  ]);
  const current = revisions.find((r) => r.rev === doc.currentRev)!;
  return { doc, content: current.content, currentAuthor: current, decisions, comments, revisions };
}

export async function listReviews(projectId: string, f: { status?: ReviewStatus; kind?: "task" | "rfc"; rfcNo?: number } = {}, limit = 200) {
  const conds: SQL[] = [eq(reviewDocuments.projectId, projectId)];
  if (f.status) conds.push(eq(reviewDocuments.status, f.status));
  if (f.kind) conds.push(eq(reviewDocuments.kind, f.kind));
  if (f.rfcNo) conds.push(eq(reviewDocuments.rfcNo, f.rfcNo)); // the RFC and the tasks that reference it
  return db
    .select({
      doc: reviewDocuments,
      // Qualified by hand: Drizzle prints the outer column bare, which the subquery would bind to review_comments.id.
      openComments: sql<number>`(select count(*)::int from review_comments c where c.document_id = review_documents.id and not c.resolved)`,
    })
    .from(reviewDocuments)
    .where(and(...conds))
    .orderBy(desc(reviewDocuments.updatedAt))
    .limit(limit);
}

export async function reviewCounts(projectId: string): Promise<Record<ReviewStatus, number>> {
  const rows = await db
    .select({ status: reviewDocuments.status, n: sql<number>`count(*)::int` })
    .from(reviewDocuments)
    .where(eq(reviewDocuments.projectId, projectId))
    .groupBy(reviewDocuments.status);
  const out = Object.fromEntries(REVIEW_STATUSES.map((s) => [s, 0])) as Record<ReviewStatus, number>;
  for (const r of rows) out[r.status] = r.n;
  return out;
}

export const approvedIsCurrent = (d: ReviewDocument) => d.status === "approved" && d.approvedRev === d.currentRev;

/** The JSON agents read (same fields as wreview). */
export function reviewJson(v: NonNullable<ReviewView>, url: string, opts: { content?: boolean; history?: boolean } = {}) {
  const d = v.doc;
  const dec = (x: (typeof v.decisions)[number]) => ({ revision: x.rev, status: x.status, reason: x.reason, reviewer: x.reviewerLabel, at: x.createdAt.toISOString() });
  const last = v.decisions.at(-1);
  return {
    id: d.id,
    url,
    task_id: d.taskId,
    kind: d.kind,
    rfc_no: d.rfcNo,
    rfc: formatRfc(d.rfcNo),
    title: d.title,
    status: d.status,
    current_revision: d.currentRev,
    approved_revision: d.approvedRev,
    approved_is_current: approvedIsCurrent(d),
    updated_at: d.updatedAt.toISOString(),
    open_comments: v.comments.filter((c) => !c.resolved).length,
    decision: last ? dec(last) : null,
    comments: v.comments.map((c) => ({ id: c.id, revision: c.rev, body: c.body, author: c.authorLabel, resolved: c.resolved, at: c.createdAt.toISOString() })),
    ...(opts.content !== false ? { content: v.content } : {}),
    ...(opts.history ? { decisions: v.decisions.map(dec) } : {}),
  };
}

export function reviewListJson(r: Awaited<ReturnType<typeof listReviews>>[number], url: string) {
  const d = r.doc;
  return {
    id: d.id,
    url,
    task_id: d.taskId,
    kind: d.kind,
    rfc_no: d.rfcNo,
    rfc: formatRfc(d.rfcNo),
    title: d.title,
    status: d.status,
    current_revision: d.currentRev,
    approved_revision: d.approvedRev,
    approved_is_current: approvedIsCurrent(d),
    open_comments: r.openComments,
    updated_at: d.updatedAt.toISOString(),
  };
}

async function requireReviewer(p: ReviewProject, user: User) {
  if (!reviewRoleAtLeast(await getReviewRole(p.id, user.id), "reviewer")) throw new ApiError(403, "forbidden", "Reviewer role required");
}

const DECISIONS = { approve: "approved", reject: "rejected", request_changes: "changes_requested" } as const;
export type DecisionInput = keyof typeof DECISIONS;

/**
 * Human-only: callers reach this from server actions with a session user, never from a token route.
 * `revision` must be the one the reviewer read; a newer revision returns 409.
 */
export async function decideReview(p: ReviewProject, reviewer: User, docId: string, decision: DecisionInput, revision: number, reason: string, meta?: RequestMeta) {
  await requireReviewer(p, reviewer);
  const status = DECISIONS[decision];
  reason = reason.trim();
  if (status !== "approved" && !reason) throw new ApiError(400, "invalid", "A reason is required to reject or request changes");
  if (reason.length > MAX_NOTE) throw new ApiError(400, "invalid", "Reason is too long");
  return db.transaction(async (tx) => {
    const [doc] = await tx
      .select()
      .from(reviewDocuments)
      .where(and(eq(reviewDocuments.id, docId), eq(reviewDocuments.projectId, p.id)))
      .for("update")
      .limit(1);
    if (!doc) throw new ApiError(404, "not_found", "Document not found");
    if (revision !== doc.currentRev) throw new ApiError(409, "stale", "The document has a newer revision. Reload and review it.", { current_revision: doc.currentRev });
    if (status === "approved" && !p.allowSelfApproval) {
      // Only a person submitting through their own session counts as self; agent tokens (even your own key) do not.
      const [rev] = await tx.select().from(reviewRevisions).where(and(eq(reviewRevisions.documentId, doc.id), eq(reviewRevisions.rev, doc.currentRev)));
      if (rev.authorType === "user" && rev.authorId === reviewer.id) throw new ApiError(403, "self_approval", "You submitted this revision. Another reviewer must approve it.");
    }
    await tx.insert(reviewDecisions).values({ documentId: doc.id, rev: doc.currentRev, status, reason, reviewerId: reviewer.id, reviewerLabel: reviewer.email });
    const [u] = await tx
      .update(reviewDocuments)
      .set({ status, approvedRev: status === "approved" ? doc.currentRev : doc.approvedRev, updatedAt: new Date() })
      .where(eq(reviewDocuments.id, doc.id))
      .returning();
    await recordAudit(
      { workspaceId: null, actor: { type: "user", id: reviewer.id, label: reviewer.email }, action: `review.${decision}`, entityType: "review", entityId: doc.id, before: { status: doc.status }, after: { project: p.slug, status, revision: doc.currentRev, reason: reason || undefined }, meta },
      tx,
    );
    return u;
  });
}

export async function addReviewComment(p: ReviewProject, user: User, docId: string, body: string, meta?: RequestMeta) {
  await requireReviewer(p, user);
  body = body.trim();
  if (!body || body.length > MAX_NOTE) throw new ApiError(400, "invalid", "Comment is required (max 10000 characters)");
  const [doc] = await db.select().from(reviewDocuments).where(and(eq(reviewDocuments.id, docId), eq(reviewDocuments.projectId, p.id))).limit(1);
  if (!doc) throw new ApiError(404, "not_found", "Document not found");
  const [c] = await db.insert(reviewComments).values({ documentId: doc.id, rev: doc.currentRev, body, authorId: user.id, authorLabel: user.email }).returning();
  await recordAudit({ workspaceId: null, actor: { type: "user", id: user.id, label: user.email }, action: "review.comment", entityType: "review", entityId: doc.id, after: { project: p.slug, comment: c.id, revision: doc.currentRev }, meta });
  return c;
}

export async function resolveReviewComment(p: ReviewProject, user: User, commentId: number, resolved: boolean) {
  await requireReviewer(p, user);
  const [row] = await db
    .update(reviewComments)
    .set({ resolved })
    .where(and(eq(reviewComments.id, commentId), sql`${reviewComments.documentId} in (select id from ${reviewDocuments} where ${reviewDocuments.projectId} = ${p.id})`))
    .returning();
  if (!row) throw new ApiError(404, "not_found", "Comment not found");
  return row;
}
