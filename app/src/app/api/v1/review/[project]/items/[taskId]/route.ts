import { ApiError } from "@/lib/access";
import { loadReview, reviewJson } from "@/lib/reviews";
import { handle, json } from "../../../../_lib/http";
import { reviewAuth } from "../../../../_lib/reviews";

type Params = { params: Promise<{ project: string; taskId: string }> };

/** Status, decision, comments and current content. ?history=1 adds every decision. */
export const GET = handle(async (req: Request, { params }: Params) => {
  const { project, taskId } = await params;
  const { auth, url } = await reviewAuth(req, project, "read");
  const v = await loadReview(auth.project.id, { taskId: decodeURIComponent(taskId) });
  if (!v) throw new ApiError(404, "not_found", "Document not found");
  return json(reviewJson(v, url(v.doc.taskId), { history: new URL(req.url).searchParams.has("history") }));
});
