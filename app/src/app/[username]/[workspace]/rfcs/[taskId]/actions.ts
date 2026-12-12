"use server";

import { revalidatePath } from "next/cache";
import { ApiError, requireWorkspaceAccess } from "@/lib/access";
import { addReviewComment, decideReview, loadReview, resolveReviewComment, type DecisionInput } from "@/lib/reviews";
import { requestMeta } from "@/lib/request";

export type ReviewActionState = { error?: string; ok?: string } | undefined;

async function context(slug: string, taskId: string) {
  const access = await requireWorkspaceAccess(slug, { minRole: "reviewer", restPath: `rfcs/${encodeURIComponent(taskId)}` });
  const v = await loadReview(access.workspace.id, { taskId });
  if (!v || !access.user) throw new ApiError(404, "not_found", "Document not found");
  return { ws: access.workspace, user: access.user, id: v.doc.id, meta: await requestMeta() };
}

function toState(e: unknown): ReviewActionState {
  if (e instanceof ApiError) return { error: e.message };
  if (e && typeof e === "object" && "digest" in e) throw e;
  console.error(e);
  return { error: "Something went wrong. Try again." };
}

const done = (owner: string, slug: string, taskId: string) => {
  revalidatePath(`/${owner}/${slug}/rfcs`);
  revalidatePath(`/${owner}/${slug}/rfcs/${encodeURIComponent(taskId)}`);
};

const OK: Record<DecisionInput, string> = { approve: "Approved.", reject: "Rejected.", request_changes: "Changes requested." };

/** Bound to (owner, slug, taskId, decision, revision): the decision applies only to the revision on screen. */
export async function decideAction(
  owner: string,
  slug: string,
  taskId: string,
  decision: DecisionInput,
  revision: number,
  _prev: ReviewActionState,
  form: FormData,
): Promise<ReviewActionState> {
  try {
    const c = await context(slug, taskId);
    await decideReview(c.ws, c.user, c.id, decision, revision, String(form.get("note") ?? ""), c.meta);
    done(owner, slug, taskId);
    return { ok: OK[decision] };
  } catch (e) {
    return toState(e);
  }
}

export async function commentAction(owner: string, slug: string, taskId: string, _prev: ReviewActionState, form: FormData): Promise<ReviewActionState> {
  try {
    const c = await context(slug, taskId);
    await addReviewComment(c.ws, c.user, c.id, String(form.get("body") ?? ""), c.meta);
    done(owner, slug, taskId);
    return { ok: "Comment added. The agent reads it through the API." };
  } catch (e) {
    return toState(e);
  }
}

export async function resolveAction(owner: string, slug: string, taskId: string, form: FormData): Promise<void> {
  const c = await context(slug, taskId);
  await resolveReviewComment(c.ws, c.user, Number(form.get("id")), form.get("resolved") === "1");
  done(owner, slug, taskId);
}
