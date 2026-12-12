import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { db } from "@/db";
import { apiTokens, members, slugHistory, users, workspaces, type ApiToken, type Role, type User, type Workspace } from "@/db/schema";
import { getSessionUser } from "./auth";
import { sha256 } from "./crypto";
import type { Actor } from "./audit";

const RANK: Record<Role, number> = { viewer: 1, reviewer: 2, admin: 3, owner: 4 };
export const roleAtLeast = (role: Role | null | undefined, min: Role) => !!role && RANK[role] >= RANK[min];

export type WorkspaceAccess = {
  workspace: Workspace;
  user: User | null;
  role: Role | null; // null = not a member
  canRead: boolean;
};

export async function findWorkspaceBySlug(slug: string): Promise<{ workspace: Workspace | null; redirectTo?: string }> {
  const [ws] = await db.select().from(workspaces).where(and(eq(workspaces.slug, slug), isNull(workspaces.deletedAt))).limit(1);
  if (ws) return { workspace: ws };
  const [old] = await db
    .select({ slug: workspaces.slug })
    .from(slugHistory)
    .innerJoin(workspaces, eq(workspaces.id, slugHistory.workspaceId))
    .where(and(eq(slugHistory.slug, slug), isNull(workspaces.deletedAt)))
    .limit(1);
  return { workspace: null, redirectTo: old?.slug };
}

export async function getRole(workspaceId: string, userId: string): Promise<Role | null> {
  const [m] = await db
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), eq(members.userId, userId)))
    .limit(1);
  return m?.role ?? null;
}

/**
 * For server components / actions under /{owner}/{slug} (legacy /w/{slug} redirects there).
 * - unknown slug: 404 (or redirect if it is an old slug; `restPath` is appended)
 * - private + no access: 404 for signed-in non-members, login redirect for anonymous (no leak of existence)
 * - minRole: requires membership of at least that role
 */
export async function requireWorkspaceAccess(slug: string, opts: { minRole?: Role; restPath?: string } = {}): Promise<WorkspaceAccess> {
  const { workspace, redirectTo } = await findWorkspaceBySlug(slug);
  if (!workspace) {
    if (redirectTo) redirect(`/w/${redirectTo}${opts.restPath ? `/${opts.restPath}` : ""}`);
    notFound();
  }
  const user = await getSessionUser();
  const role = user ? await getRole(workspace.id, user.id) : null;
  const canRead = workspace.visibility === "public" || role !== null;
  // Canonical login target: /{owner}/{slug}/... (falls back to legacy /w/... when owner is unknown).
  let owner: string | null = null;
  if (workspace.createdBy) {
    const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, workspace.createdBy)).limit(1);
    if (u?.username) owner = u.username;
  }
  if (!owner) {
    const [m] = await db.select({ username: users.username }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.workspaceId, workspace.id)).limit(1);
    if (m?.username) owner = m.username;
  }
  const here = owner ? `/${owner}/${slug}${opts.restPath ? `/${opts.restPath}` : ""}` : `/w/${slug}${opts.restPath ? `/${opts.restPath}` : ""}`;
  if (!canRead) {
    if (!user) redirect(`/login?next=${encodeURIComponent(here)}`);
    notFound();
  }
  if (opts.minRole && !roleAtLeast(role, opts.minRole)) {
    if (!user) redirect(`/login?next=${encodeURIComponent(here)}`);
    notFound();
  }
  return { workspace, user, role, canRead };
}

export const userActor = (u: User): Actor => ({ type: "user", id: u.id, label: u.email });
export const tokenActor = (t: ApiToken): Actor => ({ type: "token", id: t.id, label: `token:${t.name}` });

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export function apiErrorResponse(e: unknown): Response {
  if (e instanceof ApiError)
    return Response.json({ error: { code: e.code, message: e.message, details: e.details } }, { status: e.status });
  console.error(e);
  return Response.json({ error: { code: "internal", message: "Internal error" } }, { status: 500 });
}

export type ApiAuth =
  | {
      kind: "token";
      token: ApiToken;
      workspace: Workspace;
      actor: Actor;
      /** Set for user-level keys: the person the key acts for; null for workspace tokens. */
      userId: string | null;
      /** Effective role of a user-level key in this workspace; null for workspace tokens. */
      role: Role | null;
    }
  | { kind: "user"; user: User; role: Role | null; workspace: Workspace; actor: Actor }
  | { kind: "anonymous"; workspace: Workspace };

/**
 * Authenticate an /api/v1/w/{slug}/... request.
 * Bearer token (a workspace token for this workspace, or a user-level key whose owner is a
 * member here), or session cookie. Anonymous allowed only for scope "read" on public workspaces.
 * Private workspace + no access => 404 (do not reveal existence).
 */
export async function authenticateApi(req: Request, slug: string, scope: "read" | "write"): Promise<ApiAuth> {
  const { workspace } = await findWorkspaceBySlug(slug);
  if (!workspace) throw new ApiError(404, "not_found", "Workspace not found");
  const authz = req.headers.get("authorization");
  if (authz?.startsWith("Basic ")) {
    const decoded = Buffer.from(authz.slice(6).trim(), "base64").toString("utf8");
    const idx = decoded.indexOf(":");
    const clientId = idx >= 0 ? decoded.slice(0, idx) : "";
    const secret = idx >= 0 ? decoded.slice(idx + 1) : "";
    const [token] = await db.select().from(apiTokens).where(eq(apiTokens.id, clientId)).limit(1);
    if (!token || token.revokedAt || !token.userId) {
      if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
      throw new ApiError(401, "unauthorized", "Invalid client credentials");
    }
    if (sha256(secret) !== token.tokenHash) {
      if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
      throw new ApiError(401, "unauthorized", "Invalid client credentials");
    }
    const role = await getRole(workspace.id, token.userId);
    if (!role) {
      if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
      throw new ApiError(401, "unauthorized", "This client does not have access to this workspace");
    }
    if (scope === "write" && !roleAtLeast(role, "admin"))
      throw new ApiError(403, "forbidden", "Your role in this workspace cannot write with a key");
    if (!token.scopes.includes(scope)) throw new ApiError(403, "forbidden", `Token lacks '${scope}' scope`);
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
    const userId = token.userId;
    return { kind: "token", token, workspace, actor: tokenActor(token), userId, role };
  }
  if (authz?.startsWith("Bearer ")) {
    const raw = authz.slice(7).trim();
    const [token] = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, sha256(raw))).limit(1);
    if (!token || token.revokedAt) {
      // Do not confirm that a private workspace exists to a caller without access.
      if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
      throw new ApiError(401, "unauthorized", "Invalid token");
    }

    let userId: string | null = null;
    let role: Role | null = null;
    if (token.workspaceId) {
      if (token.workspaceId !== workspace.id) {
        if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
        throw new ApiError(401, "unauthorized", "Invalid token");
      }
    } else if (token.userId) {
      // User-level key: it reaches every workspace its owner is a member of.
      userId = token.userId;
      role = await getRole(workspace.id, token.userId);
      if (!role) {
        if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
        throw new ApiError(401, "unauthorized", "This key does not have access to this workspace");
      }
      if (scope === "write" && !roleAtLeast(role, "admin"))
        throw new ApiError(403, "forbidden", "Your role in this workspace cannot write with a key");
    } else {
      if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
      throw new ApiError(401, "unauthorized", "Invalid token");
    }

    if (!token.scopes.includes(scope)) throw new ApiError(403, "forbidden", `Token lacks '${scope}' scope`);
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
    return { kind: "token", token, workspace, actor: tokenActor(token), userId, role };
  }
  const user = await getSessionUser();
  if (user) {
    const role = await getRole(workspace.id, user.id);
    if (role) return { kind: "user", user, role, workspace, actor: userActor(user) };
  }
  if (scope === "read" && workspace.visibility === "public") return { kind: "anonymous", workspace };
  if (workspace.visibility === "private") throw new ApiError(404, "not_found", "Workspace not found");
  // Public workspace, write scope: signed-in non-member is forbidden; anonymous must authenticate.
  if (user) throw new ApiError(403, "forbidden", "Not a member of this workspace");
  throw new ApiError(401, "unauthorized", "Authentication required");
}

/** Token group restriction: null = all; "" means root. */
export function tokenAllowsGroup(auth: ApiAuth, groupSlug: string | null): boolean {
  if (auth.kind !== "token" || !auth.token.groupScope) return true;
  return auth.token.groupScope.includes(groupSlug ?? "");
}
