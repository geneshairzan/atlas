import "server-only";
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { members, slugHistory, workspaces, type Role, type Workspace } from "@/db/schema";
import { validateWorkspaceSlug } from "./slug";

/** Error message, or null if `slug` can be used (optionally by `workspaceId` itself, e.g. reclaiming its own old slug). */
export async function checkSlugAvailable(slug: string, workspaceId?: string): Promise<string | null> {
  const invalid = validateWorkspaceSlug(slug);
  if (invalid) return invalid;
  const [taken] = await db
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(workspaceId ? and(eq(workspaces.slug, slug), ne(workspaces.id, workspaceId)) : eq(workspaces.slug, slug))
    .limit(1);
  if (taken) return "This slug is already taken.";
  const [old] = await db.select().from(slugHistory).where(eq(slugHistory.slug, slug)).limit(1);
  if (old && old.workspaceId !== workspaceId) return "This slug is already taken.";
  return null;
}

export async function listMyWorkspaces(userId: string): Promise<(Workspace & { role: Role })[]> {
  const rows = await db
    .select({ ws: workspaces, role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(eq(members.userId, userId), isNull(workspaces.deletedAt)))
    .orderBy(asc(workspaces.name));
  return rows.map((r) => ({ ...r.ws, role: r.role }));
}

export async function listPublicWorkspaces(): Promise<Workspace[]> {
  return db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.visibility, "public"), isNull(workspaces.deletedAt)))
    .orderBy(asc(workspaces.name));
}

export const ROLE_LABEL: Record<Role, string> = { owner: "Owner", admin: "Admin", reviewer: "Reviewer", viewer: "Viewer" };
export const ASSIGNABLE_ROLES: Role[] = ["admin", "reviewer", "viewer"];
export const isAssignableRole = (r: string): r is Role => (ASSIGNABLE_ROLES as string[]).includes(r);
