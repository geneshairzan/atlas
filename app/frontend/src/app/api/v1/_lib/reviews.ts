import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, type ApiToken, type ReviewProject, type ReviewRole } from "@/db/schema";
import { ApiError, tokenActor, userActor } from "@/lib/access";
import type { Actor } from "@/lib/audit";
import { getSessionUser } from "@/lib/auth";
import { sha256 } from "@/lib/crypto";
import { enforceApiLimit } from "@/lib/ratelimit";
import { requestMetaFrom } from "@/lib/request";
import { reviewPath } from "@/lib/reviews";
import { findReviewProject, getReviewRole, reviewRoleAtLeast } from "@/lib/review-projects";

export type ProjectParams = { params: Promise<{ project: string }> };

export type ReviewAuth = { project: ReviewProject; actor: Actor; kind: "token" | "user"; role: ReviewRole | null };

const hidden = () => new ApiError(404, "not_found", "Review project not found");

/**
 * Key from `Authorization`: Bearer <token>, or Basic <client_id:secret> (MCP OAuth clients, user-level only).
 * null = no key header (session or anonymous). Invalid or revoked key = 401.
 */
export async function reviewToken(req: Request): Promise<ApiToken | null> {
  const authz = req.headers.get("authorization");
  let token: ApiToken | undefined;
  if (authz?.startsWith("Bearer ")) {
    [token] = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, sha256(authz.slice(7).trim()))).limit(1);
  } else if (authz?.startsWith("Basic ")) {
    const decoded = Buffer.from(authz.slice(6).trim(), "base64").toString("utf8");
    const i = decoded.indexOf(":");
    const [id, secret] = i >= 0 ? [decoded.slice(0, i), decoded.slice(i + 1)] : ["", ""];
    if (/^[0-9a-f-]{36}$/i.test(id)) [token] = await db.select().from(apiTokens).where(eq(apiTokens.id, id)).limit(1);
    if (token && (!token.userId || sha256(secret) !== token.tokenHash)) token = undefined;
  } else return null;
  if (!token || token.revokedAt) throw new ApiError(401, "unauthorized", "Invalid token");
  return token;
}

/**
 * Authenticate an /api/v1/review/{project}/... call. Review is separate from document workspaces:
 * - project token: this project only
 * - user-level key: projects where its owner is a member; write needs role reviewer or owner
 * - session: project members
 * Workspace tokens never reach review. No anonymous access; unknown project and no access both give 404.
 */
export async function reviewAuth(req: Request, projectSlug: string, scope: "read" | "write") {
  const token = await reviewToken(req);
  let auth: ReviewAuth;
  if (token) {
    enforceApiLimit(scope, `token:${token.id}`);
    if (!token.reviewProjectId && !token.userId) throw new ApiError(403, "forbidden", "Workspace tokens cannot access review");
    const project = await findReviewProject(projectSlug);
    if (!project) throw hidden();
    let role: ReviewRole | null = null;
    if (token.reviewProjectId) {
      if (token.reviewProjectId !== project.id) throw hidden();
    } else {
      role = await getReviewRole(project.id, token.userId!);
      if (!role) throw hidden();
      if (scope === "write" && !reviewRoleAtLeast(role, "reviewer")) throw new ApiError(403, "forbidden", "Your role in this review project cannot write with a key");
    }
    if (!token.scopes.includes(scope)) throw new ApiError(403, "forbidden", `Token lacks '${scope}' scope`);
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
    auth = { project, actor: tokenActor(token), kind: "token", role };
  } else {
    const user = await getSessionUser();
    if (!user) throw new ApiError(401, "unauthorized", "Authentication required");
    enforceApiLimit(scope, `ip:${requestMetaFrom(req).ip ?? "unknown"}`);
    const project = await findReviewProject(projectSlug);
    const role = project ? await getReviewRole(project.id, user.id) : null;
    if (!project || !role) throw hidden();
    if (scope === "write" && !reviewRoleAtLeast(role, "reviewer")) throw new ApiError(403, "forbidden", "Viewers cannot submit");
    auth = { project, actor: userActor(user), kind: "user", role };
  }
  return { auth, url: (taskId: string) => reviewPath(auth.project.slug, taskId) };
}
