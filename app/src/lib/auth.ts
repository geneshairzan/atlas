import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { invites, members, sessions, users, workspaces, type User } from "@/db/schema";
import { randomToken, sha256 } from "./crypto";
import { recordAudit } from "./audit";
import type { RequestMeta } from "./request";
import { deriveFlags, type SentraUserInfo } from "./sentra";
import { ensureUsername } from "./usernames";

/**
 * Sign-in is delegated to SENTRA (see src/lib/sentra.ts and /auth/*).
 * ATLAS keeps its own short session cookie after a successful SENTRA sign-in.
 * Re-authentication is silent while the SENTRA single sign-on session is alive.
 */
export const SESSION_COOKIE = "atlas_session";
const SESSION_HOURS = Number(process.env.SESSION_HOURS ?? 12);

const cookieBase = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
});

/** Create a session row and set the cookie. Call only from a server action or route handler. */
export async function createSession(userId: string, meta?: RequestMeta) {
  const raw = randomToken(32);
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 36e5);
  await db.insert(sessions).values({ id: sha256(raw), userId, expiresAt, ip: meta?.ip, userAgent: meta?.userAgent, lastSeenAt: new Date() });
  (await cookies()).set(SESSION_COOKIE, raw, { ...cookieBase(), expires: expiresAt });
}

export async function destroySession() {
  const jar = await cookies();
  const raw = jar.get(SESSION_COOKIE)?.value;
  if (raw) await db.delete(sessions).where(eq(sessions.id, sha256(raw)));
  jar.delete(SESSION_COOKIE);
}

/** sha256 id of the current session, or null. */
export async function currentSessionId(): Promise<string | null> {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  return raw ? sha256(raw) : null;
}

/** Current user or null. Safe to call from server components. */
export async function getSessionUser(): Promise<User | null> {
  const id = await currentSessionId();
  if (!id) return null;
  const rows = await db
    .select({ user: users, lastSeenAt: sessions.lastSeenAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  // Touch at most once per 5 minutes.
  if (!row.lastSeenAt || Date.now() - row.lastSeenAt.getTime() > 5 * 6e4) {
    await db.update(sessions).set({ lastSeenAt: new Date() }).where(eq(sessions.id, id));
  }
  return row.user;
}

/** Current user or redirect to /login?next=... */
export async function requireUser(next?: string): Promise<User> {
  const u = await getSessionUser();
  if (!u) redirect(`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  return u;
}

/** Only relative, same-site paths are allowed as post-login targets. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  return next;
}

/**
 * Create or refresh the local user from SENTRA claims, then apply pending invites
 * for a verified email. Returns the user.
 */
export async function upsertUserFromSentra(info: SentraUserInfo, meta?: RequestMeta): Promise<User> {
  const flags = deriveFlags(info);
  const email = (info.email ?? "").trim().toLowerCase();
  const values = {
    sentraId: info.auth_id,
    email,
    emailVerified: !!info.email_verified,
    name: info.name?.trim() || email || info.auth_id,
    avatarUrl: info.picture ?? null,
    isPlatformAdmin: flags.isPlatformAdmin,
    canCreateWorkspace: flags.canCreateWorkspace,
    sentraRoles: info.roles,
    lastLoginAt: new Date(),
  };
  const user = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(users).where(eq(users.sentraId, info.auth_id)).limit(1);
    let user: User;
    if (existing) {
      [user] = await tx.update(users).set(values).where(eq(users.id, existing.id)).returning();
    } else {
      [user] = await tx.insert(users).values(values).returning();
      await recordAudit(
        { workspaceId: null, actor: { type: "user", id: user.id, label: user.email || user.sentraId }, action: "user.create", entityType: "user", entityId: user.id, after: { email, sentraId: info.auth_id }, meta },
        tx,
      );
    }

    // Pending invites: only for a verified email, so nobody can claim an invite by typing an address.
    if (email && info.email_verified) {
      const pending = await tx
        .select({ invite: invites })
        .from(invites)
        .innerJoin(workspaces, eq(workspaces.id, invites.workspaceId))
        .where(and(sql`lower(${invites.email}) = ${email}`, isNull(invites.usedAt), gt(invites.expiresAt, new Date()), isNull(workspaces.deletedAt)));
      for (const { invite } of pending) {
        await tx.insert(members).values({ workspaceId: invite.workspaceId, userId: user.id, role: invite.role }).onConflictDoNothing();
        await tx.update(invites).set({ usedAt: new Date() }).where(eq(invites.id, invite.id));
        await recordAudit(
          { workspaceId: invite.workspaceId, actor: { type: "user", id: user.id, label: user.email }, action: "member.join", entityType: "member", entityId: user.id, after: { role: invite.role, via: "invite" }, meta },
          tx,
        );
      }
    }
    return user;
  });
  // Outside the transaction: the new row must be visible before the handle is chosen.
  return ensureUsername(user);
}
