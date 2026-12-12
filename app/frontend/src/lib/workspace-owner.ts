import "server-only";

import { eq } from "drizzle-orm";
import { db } from "@/db";
import { members, users, workspaces, type Workspace } from "@/db/schema";
import { findWorkspaceBySlug } from "./access";

/** Canonical owner username for GitHub-style URLs. Creator first, else first owner member. */
export async function getWorkspaceOwnerUsername(ws: Workspace): Promise<string | null> {
  if (ws.createdBy) {
    const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, ws.createdBy)).limit(1);
    if (u?.username) return u.username;
  }
  const [m] = await db
    .select({ username: users.username })
    .from(members)
    .innerJoin(users, eq(users.id, members.userId))
    .where(eq(members.workspaceId, ws.id))
    .limit(1);
  // Prefer an owner, but any member username keeps URLs stable.
  if (m?.username) return m.username;
  return null;
}

export const workspacePath = (owner: string | null, slug: string) =>
  owner ? `/${owner}/${slug}` : `/w/${slug}`;

export const workspacePagePath = (owner: string | null, slug: string, path?: string) => {
  const base = workspacePath(owner, slug);
  if (!path || path === "index" || path === "") return base;
  if (path.endsWith("/index")) return `${base}/${path.slice(0, -"/index".length)}`;
  return `${base}/${path}`;
};

export const workspaceSystemUrl = (owner: string | null | undefined, slug: string, rest = "") =>
  `${workspacePath(owner ?? null, slug)}${rest ? `/${rest}` : ""}`;

/** Resolve /{owner}/{slug}: workspace by slug, plus canonical owner. Handles old slugs. */
export async function resolveOwnerWorkspace(owner: string, slug: string): Promise<{
  workspace: Workspace | null;
  owner: string | null;
  canonicalPath: string | null;
  redirectTo?: string;
}> {
  const { workspace, redirectTo } = await findWorkspaceBySlug(slug);
  if (!workspace) {
    if (redirectTo) {
      const r = await findWorkspaceBySlug(redirectTo);
      if (r.workspace) {
        const canonicalOwner = await getWorkspaceOwnerUsername(r.workspace);
        return { workspace: null, owner: canonicalOwner, canonicalPath: null, redirectTo: workspacePath(canonicalOwner, r.workspace.slug) };
      }
    }
    return { workspace: null, owner: null, canonicalPath: null };
  }
  if (redirectTo) {
    const canonicalOwner = await getWorkspaceOwnerUsername(workspace);
    return { workspace: null, owner: canonicalOwner, canonicalPath: null, redirectTo: workspacePath(canonicalOwner, workspace.slug) };
  }
  const canonicalOwner = await getWorkspaceOwnerUsername(workspace);
  const canonicalPath = workspacePath(canonicalOwner, workspace.slug);
  return { workspace, owner: canonicalOwner, canonicalPath };
}
