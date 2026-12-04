"use server";

import { and, eq, gt, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { currentSessionId, requireUser } from "@/lib/auth";
import { userActor } from "@/lib/access";
import { recordAudit } from "@/lib/audit";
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
