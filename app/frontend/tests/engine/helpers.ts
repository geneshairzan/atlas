import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, auditEvents, members, pages, users, workspaces, type ApiToken, type Role, type User, type Workspace } from "@/db/schema";
import { newApiToken, randomToken } from "@/lib/crypto";
import type { Actor } from "@/lib/audit";

export type Fixture = {
  ws: Workspace;
  owner: User;
  reviewer: User;
  token: ApiToken; // created by owner, write+read
  tokenActor: Actor;
  ownerActor: Actor;
  cleanup: () => Promise<void>;
  mkUser: (role: Role | null) => Promise<User>;
  mkToken: (opts?: { createdBy?: string; groupScope?: string[] | null; scopes?: string[] }) => Promise<{ token: ApiToken; actor: Actor }>;
  refresh: () => Promise<Workspace>;
};

export async function setup(name: string, opts: { requireReview?: boolean; allowSelfApproval?: boolean } = {}): Promise<Fixture> {
  const suffix = randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, "x");
  const createdUsers: string[] = [];
  const mkUserRaw = async () => {
    const [u] = await db
      .insert(users)
      .values({ sentraId: `usr_btest_${suffix}_${createdUsers.length}`, email: `b-test-${suffix}-${createdUsers.length}@example.test`, name: "Test" })
      .returning();
    createdUsers.push(u.id);
    return u;
  };
  const owner = await mkUserRaw();
  const [ws] = await db
    .insert(workspaces)
    .values({
      name: `B test ${name}`,
      slug: `b-test-${name}-${suffix}`.slice(0, 40).replace(/-+$/, ""),
      requireReview: opts.requireReview ?? false,
      allowSelfApproval: opts.allowSelfApproval ?? false,
      createdBy: owner.id,
    })
    .returning();
  await db.insert(members).values({ workspaceId: ws.id, userId: owner.id, role: "owner" });

  const mkUser = async (role: Role | null) => {
    const u = await mkUserRaw();
    if (role) await db.insert(members).values({ workspaceId: ws.id, userId: u.id, role });
    return u;
  };
  const mkToken: Fixture["mkToken"] = async (o = {}) => {
    const t = newApiToken();
    const [token] = await db
      .insert(apiTokens)
      .values({
        workspaceId: ws.id,
        name: `agent-${randomToken(3)}`,
        tokenHash: t.hash,
        prefix: t.prefix,
        scopes: o.scopes ?? ["read", "write"],
        groupScope: o.groupScope ?? null,
        createdBy: o.createdBy ?? owner.id,
      })
      .returning();
    return { token, actor: { type: "token", id: token.id, label: `token:${token.name}` } };
  };
  const reviewer = await mkUser("reviewer");
  const { token, actor: tokenActor } = await mkToken();

  return {
    ws,
    owner,
    reviewer,
    token,
    tokenActor,
    ownerActor: { type: "user", id: owner.id, label: owner.email },
    mkUser,
    mkToken,
    refresh: async () => (await db.select().from(workspaces).where(eq(workspaces.id, ws.id)))[0],
    cleanup: async () => {
      // pages first: pages.group_id is ON DELETE RESTRICT, which a workspace cascade can trip over.
      await db.delete(pages).where(eq(pages.workspaceId, ws.id));
      await db.delete(workspaces).where(eq(workspaces.id, ws.id));
      await db.delete(auditEvents).where(eq(auditEvents.workspaceId, ws.id));
      await db.delete(users).where(inArray(users.id, createdUsers));
    },
  };
}

export async function expectApiError(p: Promise<unknown>, status: number, code?: string) {
  try {
    await p;
  } catch (e) {
    const err = e as { status?: number; code?: string; details?: unknown };
    if (err.status !== status || (code && err.code !== code))
      throw new Error(`expected ApiError ${status}${code ? `/${code}` : ""}, got ${err.status}/${err.code}: ${(e as Error).message}`);
    return err;
  }
  throw new Error(`expected ApiError ${status}, but the call succeeded`);
}

export const closeDb = async () => {
  await (globalThis as unknown as { pg?: { end: () => Promise<void> } }).pg?.end();
};
