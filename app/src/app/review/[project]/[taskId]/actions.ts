"use server";

import { revalidatePath } from "next/cache";
import { ApiError } from "@/lib/access";
import { addReviewComment, decideReview, loadReview, projectPath, resolveReviewComment, type DecisionInput } from "@/lib/reviews";
import { requireReviewAccess } from "@/lib/review-projects";
import { requestMeta } from "@/lib/request";

export type ReviewActionState = { error?: string; ok?: string } | undefined;

async function context(slug: string, taskId: string) {
  const access = await requireReviewAccess(slug, "reviewer", encodeURIComponent(taskId));
  const v = await loadReview(access.project.id, { taskId });
  if (!v) throw new ApiError(404, "not_found", "Document not found");
  return { project: access.project, user: access.user, id: v.doc.id, meta: await requestMeta() };
}

function toState(e: unknown): ReviewActionState {
  if (e instanceof ApiError) return { error: e.message };
  if (e && typeof e === "object" && "digest" in e) throw e;
  console.error(e);
  return { error: "Something went wrong. Try again." };
}

const done = (slug: string, taskId: string) => {
  revalidatePath(projectPath(slug));
  revalidatePath(`${projectPath(slug)}/${encodeURIComponent(taskId)}`);
};

const OK: Record<DecisionInput, string> = { approve: "Approved.", reject: "Rejected.", request_changes: "Changes requested." };

/** Bound to (project slug, taskId, decision, revision): the decision applies only to the revision on screen. */
export async function decideAction(
  slug: string,
  taskId: string,
  decision: DecisionInput,
  revision: number,
  _prev: ReviewActionState,
  form: FormData,
): Promise<ReviewActionState> {
  try {
    const c = await context(slug, taskId);
    await decideReview(c.project, c.user, c.id, decision, revision, String(form.get("note") ?? ""), c.meta);
    done(slug, taskId);
    return { ok: OK[decision] };
  } catch (e) {
    return toState(e);
  }
}

export async function commentAction(slug: string, taskId: string, _prev: ReviewActionState, form: FormData): Promise<ReviewActionState> {
  try {
    const c = await context(slug, taskId);
    await addReviewComment(c.project, c.user, c.id, String(form.get("body") ?? ""), c.meta);
    done(slug, taskId);
    return { ok: "Comment added. The agent reads it through the API." };
  } catch (e) {
    return toState(e);
  }
}

export async function resolveAction(slug: string, taskId: string, form: FormData): Promise<void> {
  const c = await context(slug, taskId);
  await resolveReviewComment(c.project, c.user, Number(form.get("id")), form.get("resolved") === "1");
  done(slug, taskId);
}
