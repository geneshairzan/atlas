import { ApiError } from "@/lib/access";
import { listReviews, loadReview, REVIEW_STATUSES, reviewJson, reviewListJson, submitReview, type ReviewStatus } from "@/lib/reviews";
import { requestMetaFrom } from "@/lib/request";
import { assertSameOrigin, handle, json } from "../../../_lib/http";
import { reviewAuth, type ProjectParams } from "../../../_lib/reviews";

/** List tasks, plans and RFCs. Query: status, kind, rfc_no (the RFC and tasks referencing it). Newest first, max 200. */
export const GET = handle(async (req: Request, { params }: ProjectParams) => {
  const { project } = await params;
  const { auth, url } = await reviewAuth(req, project, "read");
  const sp = new URL(req.url).searchParams;
  const status = sp.get("status");
  const kind = sp.get("kind");
  if (status && !REVIEW_STATUSES.includes(status as ReviewStatus)) throw new ApiError(400, "invalid", `status must be one of ${REVIEW_STATUSES.join(", ")}`);
  if (kind && kind !== "task" && kind !== "rfc") throw new ApiError(400, "invalid", "kind must be task or rfc");
  const rfcNo = sp.get("rfc_no") ? Number(sp.get("rfc_no")!.replace(/^rfc-/i, "")) : undefined;
  if (rfcNo !== undefined && (!Number.isInteger(rfcNo) || rfcNo < 1)) throw new ApiError(400, "invalid", "rfc_no must be a positive integer");
  const rows = await listReviews(auth.project.id, { status: (status as ReviewStatus) || undefined, kind: (kind as "task" | "rfc") || undefined, rfcNo });
  return json({ reviews: rows.map((r) => reviewListJson(r, url(r.doc.taskId))) });
});

/** Body: { task_id, content, kind?, rfc_no? }. Same task_id = whole document replaced as a new revision. */
export const POST = handle(async (req: Request, { params }: ProjectParams) => {
  const { project } = await params;
  const { auth, url } = await reviewAuth(req, project, "write");
  assertSameOrigin(req, auth);
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) throw new ApiError(415, "unsupported_media_type", "Content-Type must be application/json");
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, "invalid", "Body is not valid JSON");
  }
  const r = await submitReview(auth.project, auth.actor, body, requestMetaFrom(req));
  const view = (await loadReview(auth.project.id, { id: r.doc.id }))!;
  return json({ ...reviewJson(view, url(r.doc.taskId), { content: false }), revision_created: r.revisionCreated }, r.created ? 201 : 200);
});
