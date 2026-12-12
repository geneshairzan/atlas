"use server";

import { eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { invites } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { userActor } from "@/lib/access";
import { requestMeta } from "@/lib/request";
import { purgeWorkspace, restoreWorkspace } from "@/lib/workspace-lifecycle";
import { done, fail, type ActionState } from "./_components/action-state";

async function requireAdmin() {
  const u = await requireUser("/admin");
  if (!u.isPlatformAdmin) notFound();
  return u;
}

export async function revokeInviteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const id = String(fd.get("id") ?? "");
  const [inv] = await db.update(invites).set({ expiresAt: new Date() }).where(eq(invites.id, id)).returning();
  if (!inv) return fail("Invite not found.");
  await recordAudit({ workspaceId: inv.workspaceId, actor: userActor(admin), action: "invite.revoke", entityType: "invite", entityId: inv.id, before: { email: inv.email }, meta: await requestMeta() });
  revalidatePath("/admin");
  return done("Revoked.");
}

export async function restoreWorkspaceAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await restoreWorkspace(String(fd.get("id") ?? ""), userActor(admin), await requestMeta());
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Restore failed.");
  }
  revalidatePath("/admin");
  return done("Workspace restored.");
}

export async function purgeWorkspaceAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const id = String(fd.get("id") ?? "");
  const confirm = String(fd.get("confirm") ?? "");
  const slug = String(fd.get("slug") ?? "");
  if (!slug || confirm !== slug) return fail("Type the slug to confirm.");
  try {
    await purgeWorkspace(id, userActor(admin));
  } catch (e) {
    return fail(e instanceof Error ? e.message : "Purge failed.");
  }
  revalidatePath("/admin");
  return done(`Workspace ${slug} permanently deleted.`);
}
