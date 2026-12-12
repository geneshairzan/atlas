"use server";

import { revalidatePath } from "next/cache";
import { ApiError } from "@/lib/access";
import { requestMeta } from "@/lib/request";
import { projectPath } from "@/lib/reviews";
import {
  addReviewMember,
  createProjectToken,
  isReviewRole,
  removeReviewMember,
  requireReviewAccess,
  revokeProjectToken,
  setReviewMemberRole,
  updateReviewProject,
} from "@/lib/review-projects";
import { done, fail, type ActionState } from "@/app/admin/_components/action-state";

/** Owner-only actions. Each re-checks access, then maps ApiError to a form error. */
async function run(slug: string, fn: (c: Awaited<ReturnType<typeof requireReviewAccess>>, meta: Awaited<ReturnType<typeof requestMeta>>) => Promise<ActionState>): Promise<ActionState> {
  const c = await requireReviewAccess(slug, "owner", "settings");
  try {
    const r = await fn(c, await requestMeta());
    revalidatePath(`${projectPath(slug)}/settings`);
    return r;
  } catch (e) {
    if (e instanceof ApiError) return fail(e.message);
    throw e;
  }
}

const role = (fd: FormData) => {
  const r = String(fd.get("role") ?? "");
  if (!isReviewRole(r)) throw new ApiError(400, "invalid", "Choose a role.");
  return r;
};

export async function updateProjectAction(slug: string, _p: ActionState, fd: FormData) {
  return run(slug, async (c, meta) => {
    await updateReviewProject(c.project, c.user, { name: String(fd.get("name") ?? ""), allowSelfApproval: fd.get("allow_self_approval") === "on" }, meta);
    return done("Saved.");
  });
}

export async function addMemberAction(slug: string, _p: ActionState, fd: FormData) {
  return run(slug, async (c, meta) => {
    await addReviewMember(c.project, c.user, String(fd.get("email") ?? ""), role(fd), meta);
    return done("Member added.");
  });
}

export async function changeMemberRoleAction(slug: string, _p: ActionState, fd: FormData) {
  return run(slug, async (c, meta) => {
    await setReviewMemberRole(c.project, c.user, String(fd.get("user_id") ?? ""), role(fd), meta);
    return done("Role changed.");
  });
}

export async function removeMemberAction(slug: string, _p: ActionState, fd: FormData) {
  return run(slug, async (c, meta) => {
    await removeReviewMember(c.project, c.user, String(fd.get("user_id") ?? ""), meta);
    return done("Removed.");
  });
}

export async function createTokenAction(slug: string, _p: ActionState, fd: FormData) {
  return run(slug, async (c, meta) => {
    const scopes = ["read", "write"].filter((s) => fd.get(`scope_${s}`) === "on");
    const raw = await createProjectToken(c.project, c.user, String(fd.get("name") ?? ""), scopes, meta);
    return done("Key created.", { secret: raw, secretLabel: "Project key. Copy it now; it is shown only once. Use as: Authorization: Bearer <key>" });
  });
}

export async function revokeTokenAction(slug: string, _p: ActionState, fd: FormData) {
  return run(slug, async (c, meta) => {
    await revokeProjectToken(c.project, c.user, String(fd.get("id") ?? ""), meta);
    return done("Revoked.");
  });
}
