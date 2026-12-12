import { ApiError } from "@/lib/access";
import { loadReview, reviewJson } from "@/lib/reviews";
import { handle, json } from "../../../../_lib/http";
import { reviewAuth } from "../../../../_lib/reviews";

type Params = { params: Promise<{ slug: string; number: string }> };

/** Look up an RFC by number: "7", "0007" or "RFC-0007". */
export const GET = handle(async (req: Request, { params }: Params) => {
  const { slug, number } = await params;
  const n = Number(number.replace(/^rfc-/i, ""));
  if (!Number.isInteger(n) || n < 1) throw new ApiError(400, "invalid", "RFC number must be a positive integer");
  const { auth, url } = await reviewAuth(req, slug, "read");
  const v = await loadReview(auth.workspace.id, { rfcNo: n });
  if (!v) throw new ApiError(404, "not_found", "RFC not found");
  return json(reviewJson(v, url(v.doc.taskId), { history: new URL(req.url).searchParams.has("history") }));
});
