"use server";

import { and, eq, isNull, gt } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { invites, members, users, type Role } from "@/db/schema";
import { requireWorkspaceAccess, roleAtLeast, userActor } from "@/lib/access";
import { recordAudit } from "@/lib/audit";
import { addMemberByEmail, EMAIL_RE, normalizeEmail } from "@/lib/invites";
import { SentraError } from "@/lib/sentra";
import { requestMeta } from "@/lib/request";
import { isAssignableRole } from "@/lib/workspaces";
import { done, fail, type ActionState } from "@/app/admin/_components/action-state";

const access = (slug: string, minRole: Role = "admin") => requireWorkspaceAccess(slug, { minRole, restPath: "members" });

async function memberOf(workspaceId: string, userId: string) {
  const [m] = await db
    .select({ role: members.role, email: users.email })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .limit(1);
  return m ?? null;
}

export async function inviteMemberAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user } = await access(slug);
  const email = normalizeEmail(String(fd.get("email") ?? ""));
  const role = String(fd.get("role") ?? "");
  if (!EMAIL_RE.test(email)) return fail("Enter a valid email.");
  if (!isAssignableRole(role)) return fail("Choose a role.");
  let r;
  try {
    r = await addMemberByEmail(workspace, email, role, userActor(user!), await requestMeta());
  } catch (e) {
    return fail(e instanceof SentraError ? `SENTRA lookup failed: ${e.message}` : "Could not add the member.");
  }
  revalidatePath(`/${owner}/${slug}/members`);
  switch (r.kind) {
    case "added": return done(`${email} added as ${role}.`);
    case "already_member": return fail("This person is already a member.");
    case "already_invited": return fail("An open invite for this email already exists.");
    case "invited": return done(`No SENTRA account found for ${email}. Invite saved: it applies when they first sign in with this verified email.`);
  }
}

export async function revokeMemberInviteAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user } = await access(slug);
  const id = String(fd.get("id") ?? "");
  const [inv] = await db.update(invites).set({ expiresAt: new Date() })
    .where(and(eq(invites.id, id), eq(invites.workspaceId, workspace.id))).returning();
  if (!inv) return fail("Invite not found.");
  await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: "invite.revoke", entityType: "invite", entityId: inv.id,
    before: { email: inv.email, role: inv.role }, meta: await requestMeta() });
  revalidatePath(`/${owner}/${slug}/members`);
  return done("Revoked.");
}

export async function changeRoleAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user, role: myRole } = await access(slug);
  const userId = String(fd.get("userId") ?? "");
  const role = String(fd.get("role") ?? "");
  if (!isAssignableRole(role)) return fail("Invalid role.");
  if (userId === user!.id) return fail("You cannot change your own role.");
  const target = await memberOf(workspace.id, userId);
  if (!target) return fail("Member not found.");
  if (target.role === "owner") return fail("Transfer ownership first.");
  if (target.role === "admin" && !roleAtLeast(myRole, "owner")) return fail("Only the owner can change an admin's role.");
  if (target.role === role) return done("No changes.");
  await db.transaction(async (tx) => {
    await tx.update(members).set({ role }).where(and(eq(members.workspaceId, workspace.id), eq(members.userId, userId)));
    await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: "member.role.change", entityType: "member", entityId: userId,
      before: { email: target.email, role: target.role }, after: { email: target.email, role }, meta: await requestMeta() }, tx);
  });
  revalidatePath(`/${owner}/${slug}/members`);
  return done("Role updated.");
}

export async function removeMemberAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user, role: myRole } = await access(slug, "viewer");
  const userId = String(fd.get("userId") ?? "");
  const self = userId === user!.id;
  if (!self && !roleAtLeast(myRole, "admin")) return fail("Only admins can remove members.");
  const target = await memberOf(workspace.id, userId);
  if (!target) return fail("Member not found.");
  if (target.role === "owner") return fail("The owner cannot be removed. Transfer ownership first.");
  if (!self && target.role === "admin" && !roleAtLeast(myRole, "owner")) return fail("Only the owner can remove an admin.");
  await db.transaction(async (tx) => {
    await tx.delete(members).where(and(eq(members.workspaceId, workspace.id), eq(members.userId, userId)));
    await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: self ? "member.leave" : "member.remove", entityType: "member", entityId: userId,
      before: { email: target.email, role: target.role }, meta: await requestMeta() }, tx);
  });
  revalidatePath(`/${owner}/${slug}/members`);
  return done("Removed.");
}

export async function transferOwnershipAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user } = await access(slug, "owner");
  const userId = String(fd.get("userId") ?? "");
  if (userId === user!.id) return fail("Choose another member.");
  const target = await memberOf(workspace.id, userId);
  if (!target) return fail("Member not found.");
  await db.transaction(async (tx) => {
    await tx.update(members).set({ role: "owner" }).where(and(eq(members.workspaceId, workspace.id), eq(members.userId, userId)));
    await tx.update(members).set({ role: "admin" }).where(and(eq(members.workspaceId, workspace.id), eq(members.userId, user!.id)));
    await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: "workspace.ownership.transfer", entityType: "workspace", entityId: workspace.id,
      before: { owner: user!.email }, after: { owner: target.email, previousOwnerRole: "admin" }, meta: await requestMeta() }, tx);
  });
  revalidatePath(`/${owner}/${slug}/members`);
  return done(`Ownership transferred to ${target.email}. You are now an admin.`);
}
