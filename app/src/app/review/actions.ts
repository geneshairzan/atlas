"use server";

import { redirect } from "next/navigation";
import { ApiError } from "@/lib/access";
import { requireUser } from "@/lib/auth";
import { requestMeta } from "@/lib/request";
import { projectPath } from "@/lib/reviews";
import { createReviewProject } from "@/lib/review-projects";
import { fail, type ActionState } from "@/app/admin/_components/action-state";

export async function createProjectAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser("/review");
  let slug: string;
  try {
    slug = (await createReviewProject(user, { slug: String(fd.get("slug") ?? ""), name: String(fd.get("name") ?? "") }, await requestMeta())).slug;
  } catch (e) {
    if (e instanceof ApiError) return fail(e.message);
    throw e;
  }
  redirect(projectPath(slug));
}
