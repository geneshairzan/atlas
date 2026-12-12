"use server";

import { redirect } from "next/navigation";
import { db } from "@/db";
import { members, workspaces } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { userActor } from "@/lib/access";
import { requestMeta } from "@/lib/request";
import { checkSlugAvailable } from "@/lib/workspaces";
import { fail, type ActionState } from "../admin/_components/action-state";

export async function createWorkspaceAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser("/new");
  if (!user.canCreateWorkspace) return fail("Your SENTRA account cannot create workspaces (missing workspace:create).");
  const name = String(fd.get("name") ?? "").trim();
  const slug = String(fd.get("slug") ?? "").trim().toLowerCase();
  const description = String(fd.get("description") ?? "").trim();
  const visibility = fd.get("visibility") === "public" ? "public" : "private";
  if (!name || name.length > 80) return fail("Name is required (up to 80 characters).");
  if (description.length > 500) return fail("Description is up to 500 characters.");
  const slugErr = await checkSlugAvailable(slug);
  if (slugErr) return fail(slugErr);
  const meta = await requestMeta();
  try {
    await db.transaction(async (tx) => {
      const [ws] = await tx.insert(workspaces).values({ name, slug, description, visibility, createdBy: user.id }).returning();
      await tx.insert(members).values({ workspaceId: ws.id, userId: user.id, role: "owner" });
      await recordAudit({ workspaceId: ws.id, actor: userActor(user), action: "workspace.create", entityType: "workspace", entityId: ws.id,
        after: { name, slug, visibility, description, requireReview: ws.requireReview }, meta }, tx);
      await recordAudit({ workspaceId: ws.id, actor: userActor(user), action: "member.add", entityType: "member", entityId: user.id,
        after: { email: user.email, role: "owner" }, meta }, tx);
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return fail("This slug is already taken.");
    throw e;
  }
  redirect(user.username ? `/${user.username}/${slug}` : `/w/${slug}`);
}
