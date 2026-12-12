import "server-only";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, members, users, workspaces, type Role } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { getSessionUser } from "@/lib/auth";
import { sha256 } from "@/lib/crypto";
import { BUILD_ID } from "@/lib/build";
import { errorResponse } from "../_lib/http";

export const dynamic = "force-dynamic";

type Row = { id: string; createdBy: string | null; name: string; slug: string; description: string; visibility: string; requireReview: boolean; role: Role | null };

async function ownerFor(id: string, createdBy: string | null): Promise<string | null> {
  if (createdBy) {
    const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, createdBy)).limit(1);
    if (u?.username) return u.username;
  }
  const [m] = await db.select({ username: users.username }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.workspaceId, id)).limit(1);
  return m?.username ?? null;
}

const toJson = async (w: Row) => {
  const owner = await ownerFor(w.id, w.createdBy);
  return {
    name: w.name,
    slug: w.slug,
    owner,
    description: w.description,
    visibility: w.visibility,
    require_review: w.requireReview,
    role: w.role,
    build_id: BUILD_ID,
    api_url: `/api/v1/w/${w.slug}`,
    web_url: owner ? `/${owner}/${w.slug}` : `/w/${w.slug}`,
  };
};

/**
 * Workspaces this caller can reach. A user-level key sees every workspace its owner
 * belongs to, which is what makes one key usable across a whole account.
 * Auth: `Authorization: Bearer at_...` (read scope) or the session cookie.
 */
export async function GET(req: Request) {
  try {
    const authz = req.headers.get("authorization");
    if (authz?.startsWith("Bearer ")) {
      const raw = authz.slice(7).trim();
      const [token] = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, sha256(raw))).limit(1);
      if (!token || token.revokedAt) throw new ApiError(401, "unauthorized", "Invalid key");
      if (!token.scopes.includes("read")) throw new ApiError(403, "forbidden", "Key lacks 'read' scope");

      if (token.workspaceId) {
        const [row] = await db
          .select({ id: workspaces.id, createdBy: workspaces.createdBy, name: workspaces.name, slug: workspaces.slug, description: workspaces.description, visibility: workspaces.visibility, requireReview: workspaces.requireReview })
          .from(workspaces)
          .where(and(eq(workspaces.id, token.workspaceId), isNull(workspaces.deletedAt)))
          .limit(1);
        if (!row) throw new ApiError(404, "not_found", "Workspace not found");
        await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
        return Response.json({ workspaces: [await toJson({ ...row, role: null })] }, { headers: { "Cache-Control": "no-store" } });
      }

      if (!token.userId) throw new ApiError(401, "unauthorized", "Invalid key");
      const rows = await db
        .select({
          id: workspaces.id,
          createdBy: workspaces.createdBy,
          name: workspaces.name,
          slug: workspaces.slug,
          description: workspaces.description,
          visibility: workspaces.visibility,
          requireReview: workspaces.requireReview,
          role: members.role,
        })
        .from(members)
        .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
        .where(and(eq(members.userId, token.userId), isNull(workspaces.deletedAt)))
        .orderBy(asc(workspaces.name));
      await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
      return Response.json({ workspaces: await Promise.all(rows.map(toJson)) }, { headers: { "Cache-Control": "no-store" } });
    }

    const user = await getSessionUser();
    if (!user) throw new ApiError(401, "unauthorized", "Authentication required");
    const rows = await db
      .select({
        id: workspaces.id,
        createdBy: workspaces.createdBy,
        name: workspaces.name,
        slug: workspaces.slug,
        description: workspaces.description,
        visibility: workspaces.visibility,
        requireReview: workspaces.requireReview,
        role: members.role,
      })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(and(eq(members.userId, user.id), isNull(workspaces.deletedAt)))
      .orderBy(asc(workspaces.name));
    return Response.json({ workspaces: await Promise.all(rows.map(toJson)) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
