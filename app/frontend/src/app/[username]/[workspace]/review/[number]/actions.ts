"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { changesets } from "@/db/schema";
import { ApiError, requireWorkspaceAccess } from "@/lib/access";
import { approveChangeset, rejectChangeset, requestChanges } from "@/lib/changesets";
import { requestMeta } from "@/lib/request";

export type ReviewActionState = { error?: string; ok?: string } | undefined;

async function context(slug: string, number: number) {
  const access = await requireWorkspaceAccess(slug, { minRole: "reviewer", restPath: `review/${number}` });
  const [cs] = await db
    .select({ id: changesets.id })
    .from(changesets)
    .where(and(eq(changesets.workspaceId, access.workspace.id), eq(changesets.number, number)))
    .limit(1);
  if (!cs || !access.user) throw new ApiError(404, "not_found", "Changeset not found");
  return { ws: access.workspace, user: access.user, id: cs.id, meta: await requestMeta() };
}

function toState(e: unknown): ReviewActionState {
  if (e instanceof ApiError) return { error: e.message };
  // Next.js redirects/notFound are thrown errors with a digest: re-throw them.
  if (e && typeof e === "object" && "digest" in e) throw e;
  console.error(e);
  return { error: "Something went wrong. Try again." };
}

const done = (owner: string, slug: string, number: number) => {
  revalidatePath(`/${owner}/${slug}/review`);
  revalidatePath(`/${owner}/${slug}/review/${number}`);
};

export async function approveAction(owner: string, slug: string, number: number, _prev: ReviewActionState, _form: FormData): Promise<ReviewActionState> {
  try {
    const c = await context(slug, number);
    await approveChangeset(c.ws, c.user, c.id, c.meta);
    done(owner, slug, number);
    return { ok: "Approved and applied." };
  } catch (e) {
    return toState(e);
  }
}

export async function rejectAction(owner: string, slug: string, number: number, _prev: ReviewActionState, form: FormData): Promise<ReviewActionState> {
  const note = String(form.get("note") ?? "").trim();
  if (!note) return { error: "A reason is required to reject." };
  try {
    const c = await context(slug, number);
    await rejectChangeset(c.ws, c.user, c.id, note, c.meta);
    done(owner, slug, number);
    return { ok: "Rejected." };
  } catch (e) {
    return toState(e);
  }
}

export async function requestChangesAction(
  owner: string,
  slug: string,
  number: number,
  _prev: ReviewActionState,
  form: FormData,
): Promise<ReviewActionState> {
  const note = String(form.get("note") ?? "").trim();
  if (!note) return { error: "A note is required when requesting changes." };
  try {
    const c = await context(slug, number);
    await requestChanges(c.ws, c.user, c.id, note, c.meta);
    done(owner, slug, number);
    return { ok: "Changes requested." };
  } catch (e) {
    return toState(e);
  }
}
