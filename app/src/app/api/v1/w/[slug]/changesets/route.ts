import { and, desc, eq, lt, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { changesetOps, changesets, changesetStatusEnum } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { submitChangeset } from "@/lib/changesets";
import { requestMetaFrom } from "@/lib/request";
import { authorLabels, visibleChangesets } from "../../../_lib/changesets";
import { assertSameOrigin, authenticateApi, changesetJson, handle, json, requireIdentified, type SlugParams } from "../../../_lib/http";

const STATUSES = changesetStatusEnum.enumValues;

export const GET = handle(async (req: Request, { params }: SlugParams) => {
  const { slug } = await params;
  const auth = await authenticateApi(req, slug, "read");
  requireIdentified(auth);
  const url = new URL(req.url);
  const status = url.searchParams.get("status");
  if (status && !STATUSES.includes(status as (typeof STATUSES)[number])) throw new ApiError(400, "invalid", `status must be one of ${STATUSES.join(", ")}`);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 200);
  const before = Number(url.searchParams.get("before")) || null;
  const conds: SQL[] = [eq(changesets.workspaceId, auth.workspace.id)];
  if (status) conds.push(eq(changesets.status, status as (typeof STATUSES)[number]));
  if (before) conds.push(lt(changesets.number, before));
  const page = await db
    // Qualified by hand: Drizzle prints the outer column bare, which the subquery would bind to changeset_ops.id.
    .select({ cs: changesets, ops: sql<number>`(select count(*)::int from changeset_ops o where o.changeset_id = changesets.id)` })
    .from(changesets)
    .where(and(...conds))
    .orderBy(desc(changesets.number))
    .limit(limit);
  // Cursor follows the unfiltered page, so group-restricted tokens may get short pages.
  const visibleIds = new Set((await visibleChangesets(auth, page.map((l) => l.cs))).map((c) => c.id));
  const list = page.filter((l) => visibleIds.has(l.cs.id));
  const labels = await authorLabels(list.map((l) => l.cs));
  return json({
    changesets: list.map((l) => ({ ...changesetJson(l.cs, labels.get(l.cs.id)), ops: l.ops })),
    next_before: page.length === limit ? page[page.length - 1].cs.number : null,
  });
});

/** Body: { message, ops: OpInput[] }. Header Idempotency-Key optional. */
export const POST = handle(async (req: Request, { params }: SlugParams) => {
  const { slug } = await params;
  const auth = await authenticateApi(req, slug, "write");
  requireIdentified(auth);
  assertSameOrigin(req, auth);
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) throw new ApiError(415, "unsupported_media_type", "Content-Type must be application/json");
  let body: { message?: unknown; ops?: unknown };
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, "invalid", "Body is not valid JSON");
  }
  const idempotencyKey = req.headers.get("idempotency-key") ?? undefined;
  const result = await submitChangeset(
    auth.workspace,
    auth.actor,
    { message: body?.message as string, ops: body?.ops as never, idempotencyKey },
    requestMetaFrom(req),
    auth,
  );
  const labels = await authorLabels([result.changeset]);
  const { getWorkspaceOwnerUsername, workspacePath } = await import("@/lib/workspace-owner");
  const owner = await getWorkspaceOwnerUsername(auth.workspace);
  return json(
    {
      changeset: changesetJson(result.changeset, labels.get(result.changeset.id)),
      status: result.changeset.status === "applied" ? "published" : result.changeset.status === "pending" ? "pending_review" : result.changeset.status,
      revisions: result.revisions,
      replayed: !!result.replayed,
      review_url: result.changeset.status === "pending" ? `${workspacePath(owner, auth.workspace.slug)}/review/${result.changeset.number}` : null,
    },
    result.replayed ? 200 : 201,
  );
});
