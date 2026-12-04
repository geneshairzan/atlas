"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspaceAccess, userActor, ApiError } from "@/lib/access";
import { submitChangeset, type OpInput } from "@/lib/changesets";
import { requestMeta } from "@/lib/request";
import { slugify, validatePathSegment } from "@/lib/slug";
import { done, fail, type ActionState } from "../../../admin/_components/action-state";

/** Group changes go through the changeset engine (admins apply immediately; audited there). */
async function run(slug: string, message: string, op: OpInput, ok: string): Promise<ActionState> {
  const { workspace, user } = await requireWorkspaceAccess(slug, { minRole: "admin", restPath: "_/groups" });
  try {
    await submitChangeset(workspace, userActor(user!), { message, ops: [op] }, await requestMeta());
  } catch (e) {
    if (e instanceof ApiError) return fail(e.message);
    throw e;
  }
  revalidatePath(`/${slug}`, "layout");
  return done(ok);
}

export async function createGroupAction(slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const name = String(fd.get("name") ?? "").trim();
  const group = String(fd.get("group") ?? "").trim().toLowerCase() || slugify(name, 80);
  const description = String(fd.get("description") ?? "").trim();
  if (!name) return fail("Name is required.");
  const err = validatePathSegment(group);
  if (err) return fail(`Slug: ${err}`);
  return run(slug, `Create group ${name}`, { op: "group.create", group, name, description }, `Group "${name}" created.`);
}

export async function renameGroupAction(slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const group = String(fd.get("group") ?? "");
  const name = String(fd.get("name") ?? "").trim();
  const description = String(fd.get("description") ?? "").trim();
  const newGroup = String(fd.get("new_group") ?? "").trim().toLowerCase();
  if (!name) return fail("Name is required.");
  if (newGroup && newGroup !== group) {
    const err = validatePathSegment(newGroup);
    if (err) return fail(`Slug: ${err}`);
  }
  return run(slug, `Update group ${group}`, {
    op: "group.rename", group, name, description, ...(newGroup && newGroup !== group ? { new_group: newGroup } : {}),
  }, "Group updated.");
}

export async function deleteGroupAction(slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const group = String(fd.get("group") ?? "");
  return run(slug, `Delete group ${group}`, { op: "group.delete", group }, "Group deleted.");
}
