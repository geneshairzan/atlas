import "server-only";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { invites, members, users, type Role, type User, type Workspace } from "@/db/schema";
import { recordAudit, type Actor } from "./audit";
import type { RequestMeta } from "./request";
import { findSentraUserByEmail, sentraAdminConfigured } from "./sentra";

const INVITE_DAYS = 30;

export const appUrl = () => (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
export const normalizeEmail = (e: string) => e.trim().toLowerCase();
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AddMemberResult =
  | { kind: "added"; user: User; source: "sentra" | "local" }
  | { kind: "invited"; inviteId: string }
  | { kind: "already_member" }
  | { kind: "already_invited" };

/**
 * Add a member by email.
 * 1. SENTRA admin API (SENTRA_API_KEY) finds the account: bind by SENTRA id, add now.
 * 2. Else a local user with that verified email exists: add now.
 * 3. Else store a pending invite; it is applied on their first SENTRA sign-in with that verified email.
 */
export async function addMemberByEmail(ws: Workspace, emailInput: string, role: Role, actor: Actor, meta?: RequestMeta): Promise<AddMemberResult> {
  const email = normalizeEmail(emailInput);
  let target: User | null = null;
  let source: "sentra" | "local" = "local";

  if (sentraAdminConfigured()) {
    const su = await findSentraUserByEmail(email);
    if (su && !su.isBanned) {
      source = "sentra";
      const [row] = await db
        .insert(users)
        .values({ sentraId: su.id, email, name: su.name || email, avatarUrl: su.avatarUrl, emailVerified: false })
        .onConflictDoUpdate({ target: users.sentraId, set: { email, name: su.name || email } })
        .returning();
      target = row;
    }
  }
  if (!target) {
    const [row] = await db.select().from(users).where(and(sql`lower(${users.email}) = ${email}`, eq(users.emailVerified, true))).limit(1);
    target = row ?? null;
  }

  if (target) {
    const user = target;
    const [exists] = await db.select({ r: members.role }).from(members).where(and(eq(members.workspaceId, ws.id), eq(members.userId, user.id))).limit(1);
    if (exists) return { kind: "already_member" };
    await db.transaction(async (tx) => {
      await tx.insert(members).values({ workspaceId: ws.id, userId: user.id, role });
      await recordAudit({ workspaceId: ws.id, actor, action: "member.add", entityType: "member", entityId: user.id, after: { email, role, source }, meta }, tx);
    });
    return { kind: "added", user, source };
  }

  const [open] = await db
    .select({ id: invites.id })
    .from(invites)
    .where(and(eq(invites.workspaceId, ws.id), sql`lower(${invites.email}) = ${email}`, isNull(invites.usedAt), gt(invites.expiresAt, new Date())))
    .limit(1);
  if (open) return { kind: "already_invited" };
  const id = await db.transaction(async (tx) => {
    const [inv] = await tx
      .insert(invites)
      .values({ email, workspaceId: ws.id, role, invitedBy: actor.type === "user" ? actor.id : null, expiresAt: new Date(Date.now() + INVITE_DAYS * 864e5) })
      .returning();
    await recordAudit({ workspaceId: ws.id, actor, action: "invite.create", entityType: "invite", entityId: inv.id, after: { email, role }, meta }, tx);
    return inv.id;
  });
  return { kind: "invited", inviteId: id };
}
