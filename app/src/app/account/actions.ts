"use server";

import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { apiTokens, sessions } from "@/db/schema";
import { currentSessionId, requireUser } from "@/lib/auth";
import { userActor } from "@/lib/access";
import { recordAudit } from "@/lib/audit";
import { newApiToken } from "@/lib/crypto";
import { requestMeta } from "@/lib/request";
import { done, fail, type ActionState } from "../admin/_components/action-state";

export async function revokeSessionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser("/account");
  const id = String(fd.get("id") ?? "");
  if (id === (await currentSessionId())) return fail("Use Sign out to end the current session.");
  const gone = await db.delete(sessions).where(and(eq(sessions.id, id), eq(sessions.userId, user.id))).returning({ id: sessions.id });
  if (!gone.length) return fail("Session not found.");
  await recordAudit({ workspaceId: null, actor: userActor(user), action: "session.revoke", entityType: "session", entityId: id.slice(0, 12), meta: await requestMeta() });
  revalidatePath("/account");
  return done("Session revoked.");
}

export async function revokeOtherSessionsAction(): Promise<ActionState> {
  const user = await requireUser("/account");
  const current = await currentSessionId();
  const gone = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, user.id), ne(sessions.id, current ?? ""), gt(sessions.expiresAt, new Date(0))))
    .returning({ id: sessions.id });
  await recordAudit({ workspaceId: null, actor: userActor(user), action: "session.revoke_others", entityType: "user", entityId: user.id, after: { count: gone.length }, meta: await requestMeta() });
  revalidatePath("/account");
  return done(`${gone.length} other session(s) signed out.`);
}

/** User-level key: reaches every workspace this user is a member of, with the user's roles. */
export async function createUserTokenAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser("/account");
  const name = String(fd.get("name") ?? "").trim();
  if (!name || name.length > 60) return fail("Name is required (up to 60 characters).");
  const scopes = ["read", "write"].filter((s) => fd.get(`scope_${s}`) === "on");
  if (!scopes.length) return fail("Choose at least one scope.");
  if (scopes.includes("write") && !scopes.includes("read")) scopes.unshift("read");

  const t = newApiToken();
  const meta = await requestMeta();
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(apiTokens).values({ userId: user.id, name, tokenHash: t.hash, prefix: t.prefix, scopes, createdBy: user.id }).returning();
    await recordAudit({
      workspaceId: null,
      actor: userActor(user),
      action: "key.create",
      entityType: "user_api_key",
      entityId: row.id,
      after: { name, prefix: t.prefix, scopes, scope: "all-workspaces" },
      meta,
    }, tx);
  });
  revalidatePath("/account");
  return done(`Key "${name}" created.`, {
    secret: t.raw,
    secretLabel: "User API key. Copy it now; it is shown only once. It works in every workspace you belong to.",
  });
}

export async function revokeUserTokenAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireUser("/account");
  const id = String(fd.get("id") ?? "");
  const revoked = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(apiTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)))
      .returning();
    if (!row) return null;
    await recordAudit({
      workspaceId: null,
      actor: userActor(user),
      action: "key.revoke",
      entityType: "user_api_key",
      entityId: row.id,
      before: { name: row.name, prefix: row.prefix, scopes: row.scopes },
      meta: await requestMeta(),
    }, tx);
    return row;
  });
  if (!revoked) return fail("Key not found or already revoked.");
  revalidatePath("/account");
  return done("Key revoked.");
}
