import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, changesets, members, pages, users, workspaces, type Role, type Workspace } from "@/db/schema";
import { roleAtLeast } from "./access";

export type DashboardWorkspace = Workspace & {
  role: Role;
  pending: number;
  pages: number;
  changesets: number;
  lastActivity: Date | null;
};

export type PendingItem = {
  id: string;
  workspaceId: string;
  number: number;
  message: string;
  status: string;
  createdAt: Date;
  authorLabel: string;
  workspaceName: string;
  workspaceSlug: string;
};

export type DashboardData = {
  workspaces: DashboardWorkspace[];
  totals: { workspaces: number; pages: number; pending: number; changesets: number };
  pending: PendingItem[];
  recent: PendingItem[];
};

const authorLabel = (email: string | null, tokenName: string | null, type: string) =>
  type === "token" ? `key:${tokenName ?? "revoked"}` : email ?? "system";

/**
 * postgres.js parses timestamps into Date objects, but drizzle's postgres-js driver
 * replaces those parsers with identity ones (see drizzle-orm/postgres-js/driver.js).
 * Columns are decoded back to Date by drizzle, raw SQL expressions such as `max(...)`
 * are not: they arrive as strings. `sql<Date>` only types them, so normalise here.
 */
const toDate = (v: Date | string | null): Date | null => {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** Everything the /[username] dashboard shows, scoped to the workspaces this user belongs to. */
export async function getDashboard(userId: string): Promise<DashboardData> {
  const rows = await db
    .select({ ws: workspaces, role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(eq(members.userId, userId), isNull(workspaces.deletedAt)))
    .orderBy(asc(workspaces.name));

  const base = rows.map((r) => ({ ...r.ws, role: r.role, pending: 0, pages: 0, changesets: 0, lastActivity: null as Date | null }));
  if (!base.length) return { workspaces: [], totals: { workspaces: 0, pages: 0, pending: 0, changesets: 0 }, pending: [], recent: [] };

  const ids = base.map((w) => w.id);
  const byId = new Map(base.map((w) => [w.id, w]));

  const [csAgg, pageAgg, feed] = await Promise.all([
    db
      .select({
        workspaceId: changesets.workspaceId,
        total: sql<number>`count(*)::int`,
        pending: sql<number>`count(*) filter (where ${changesets.status} = 'pending')::int`,
        last: sql<Date | string | null>`max(${changesets.createdAt})`,
      })
      .from(changesets)
      .where(inArray(changesets.workspaceId, ids))
      .groupBy(changesets.workspaceId),
    db
      .select({
        workspaceId: pages.workspaceId,
        total: sql<number>`count(*)::int`,
        last: sql<Date | string | null>`max(${pages.updatedAt})`,
      })
      .from(pages)
      .where(and(inArray(pages.workspaceId, ids), isNull(pages.deletedAt)))
      .groupBy(pages.workspaceId),
    db
      .select({
        id: changesets.id,
        workspaceId: changesets.workspaceId,
        number: changesets.number,
        message: changesets.message,
        status: changesets.status,
        createdAt: changesets.createdAt,
        authorType: changesets.authorType,
        email: users.email,
        tokenName: apiTokens.name,
        wsName: workspaces.name,
        wsSlug: workspaces.slug,
      })
      .from(changesets)
      .innerJoin(workspaces, eq(workspaces.id, changesets.workspaceId))
      .leftJoin(users, eq(users.id, changesets.authorUserId))
      .leftJoin(apiTokens, eq(apiTokens.id, changesets.authorTokenId))
      .where(and(inArray(changesets.workspaceId, ids), isNull(workspaces.deletedAt)))
      .orderBy(desc(changesets.createdAt))
      .limit(24),
  ]);

  for (const a of csAgg) {
    const w = byId.get(a.workspaceId);
    if (!w) continue;
    w.changesets = a.total;
    w.pending = a.pending;
    w.lastActivity = toDate(a.last);
  }
  for (const p of pageAgg) {
    const w = byId.get(p.workspaceId);
    if (!w) continue;
    w.pages = p.total;
    const last = toDate(p.last);
    if (last && (!w.lastActivity || last > w.lastActivity)) w.lastActivity = last;
  }

  const reviewerIds = new Set(base.filter((w) => roleAtLeast(w.role, "reviewer")).map((w) => w.id));
  const toItem = (f: (typeof feed)[number]): PendingItem => ({
    id: f.id,
    workspaceId: f.workspaceId,
    number: f.number,
    message: f.message,
    status: f.status,
    createdAt: f.createdAt,
    authorLabel: authorLabel(f.email, f.tokenName, f.authorType),
    workspaceName: f.wsName,
    workspaceSlug: f.wsSlug,
  });
  const items = feed.map(toItem);

  return {
    workspaces: base,
    totals: {
      workspaces: base.length,
      pages: base.reduce((n, w) => n + w.pages, 0),
      pending: base.filter((w) => roleAtLeast(w.role, "reviewer")).reduce((n, w) => n + w.pending, 0),
      changesets: base.reduce((n, w) => n + w.changesets, 0),
    },
    pending: items.filter((i) => i.status === "pending" && reviewerIds.has(i.workspaceId)).slice(0, 12),
    recent: items.slice(0, 12),
  };
}
