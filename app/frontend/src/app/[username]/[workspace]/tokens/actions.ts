"use server";

import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { apiTokens, groups } from "@/db/schema";
import { requireWorkspaceAccess, userActor } from "@/lib/access";
import { recordAudit } from "@/lib/audit";
import { newApiToken } from "@/lib/crypto";
import { requestMeta } from "@/lib/request";
import { done, fail, type ActionState } from "@/app/admin/_components/action-state";

const access = (slug: string) => requireWorkspaceAccess(slug, { minRole: "admin", restPath: "tokens" });

export async function createTokenAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user } = await access(slug);
  const name = String(fd.get("name") ?? "").trim();
  if (!name || name.length > 60) return fail("Name is required (up to 60 characters).");
  const scopes = ["read", "write"].filter((s) => fd.get(`scope_${s}`) === "on");
  if (!scopes.length) return fail("Choose at least one scope.");
  if (scopes.includes("write") && !scopes.includes("read")) scopes.unshift("read"); // writers must read bases
  let groupScope: string[] | null = null;
  if (fd.get("restrict") === "on") {
    const picked = fd.getAll("groups").map(String);
    if (!picked.length) return fail("Pick at least one group, or turn off the restriction.");
    const valid = new Set([""].concat((await db.select({ slug: groups.slug }).from(groups).where(eq(groups.workspaceId, workspace.id))).map((g) => g.slug)));
    if (picked.some((g) => !valid.has(g))) return fail("Unknown group.");
    groupScope = picked;
  }
  const t = newApiToken();
  const meta = await requestMeta();
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(apiTokens).values({ workspaceId: workspace.id, name, tokenHash: t.hash, prefix: t.prefix, scopes, groupScope, createdBy: user!.id }).returning();
    await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: "token.create", entityType: "api_token", entityId: row.id,
      after: { name, prefix: t.prefix, scopes, groupScope }, meta }, tx);
  });
  revalidatePath(`/${owner}/${slug}/tokens`);
  return done(`Token "${name}" created.`, { secret: t.raw, secretLabel: "API token. Copy it now; it is shown only once. Use as: Authorization: Bearer <token>" });
}

export async function revokeTokenAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user } = await access(slug);
  const id = String(fd.get("id") ?? "");
  const meta = await requestMeta();
  const revoked = await db.transaction(async (tx) => {
    const [row] = await tx.update(apiTokens).set({ revokedAt: new Date() })
      .where(and(eq(apiTokens.id, id), eq(apiTokens.workspaceId, workspace.id), isNull(apiTokens.revokedAt))).returning();
    if (!row) return null;
    await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: "token.revoke", entityType: "api_token", entityId: row.id,
      before: { name: row.name, prefix: row.prefix, scopes: row.scopes }, meta }, tx);
    return row;
  });
  if (!revoked) return fail("Token not found or already revoked.");
  revalidatePath(`/${owner}/${slug}/tokens`);
  return done("Revoked.");
}
