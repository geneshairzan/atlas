import "server-only";
import { inArray } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, changesetOps, users, type Changeset } from "@/db/schema";
import type { ApiAuth } from "@/lib/access";
import { canSeeGroup, hasGroupScope, pathGroup } from "./http";

/** Author labels for a list of changesets: `token:<name>` or the user's email. */
export async function authorLabels(list: Changeset[]): Promise<Map<string, { type: string; label: string | null }>> {
  const tokenIds = [...new Set(list.map((c) => c.authorTokenId).filter(Boolean) as string[])];
  const userIds = [...new Set(list.map((c) => c.authorUserId).filter(Boolean) as string[])];
  const [ts, us] = await Promise.all([
    tokenIds.length ? db.select({ id: apiTokens.id, name: apiTokens.name }).from(apiTokens).where(inArray(apiTokens.id, tokenIds)) : [],
    userIds.length ? db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, userIds)) : [],
  ]);
  const tName = new Map(ts.map((t) => [t.id, `token:${t.name}`]));
  const uName = new Map(us.map((u) => [u.id, u.email]));
  return new Map(
    list.map((c) => [
      c.id,
      { type: c.authorType, label: c.authorType === "token" ? (c.authorTokenId ? tName.get(c.authorTokenId) ?? null : null) : c.authorUserId ? uName.get(c.authorUserId) ?? null : null },
    ]),
  );
}

/** Groups (null = root) each changeset touches: page paths (incl. move targets) and group ops (incl. renamed slug). */
export async function changesetGroups(ids: string[]): Promise<Map<string, Set<string | null>>> {
  const out = new Map<string, Set<string | null>>(ids.map((id) => [id, new Set<string | null>()]));
  if (!ids.length) return out;
  const ops = await db
    .select({ changesetId: changesetOps.changesetId, path: changesetOps.path, newPath: changesetOps.newPath, groupSlug: changesetOps.groupSlug, meta: changesetOps.meta })
    .from(changesetOps)
    .where(inArray(changesetOps.changesetId, ids));
  for (const op of ops) {
    const set = out.get(op.changesetId)!;
    if (op.groupSlug) {
      set.add(op.groupSlug);
      const renamed = op.meta && typeof op.meta === "object" ? (op.meta as Record<string, unknown>).newSlug ?? (op.meta as Record<string, unknown>).new_group : null;
      if (typeof renamed === "string" && renamed) set.add(renamed);
    }
    if (op.path) set.add(pathGroup(op.path));
    if (op.newPath) set.add(pathGroup(op.newPath));
  }
  return out;
}

/**
 * Changesets a caller may see. Group-restricted tokens only see changesets whose every
 * touched group is in scope; everyone else sees all.
 */
export async function visibleChangesets<T extends { id: string }>(auth: ApiAuth, list: T[]): Promise<T[]> {
  if (!hasGroupScope(auth) || !list.length) return list;
  const groups = await changesetGroups(list.map((c) => c.id));
  return list.filter((c) => [...(groups.get(c.id) ?? [])].every((g) => canSeeGroup(auth, g)));
}
