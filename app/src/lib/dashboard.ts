import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, changesets, members, pages, reviewDocuments, users, workspaces, type Role, type Workspace } from "@/db/schema";
import { roleAtLeast } from "./access";

export type DashboardWorkspace = Workspace & {
  role: Role;
  pending: number;
  rfcsWaiting: number;
  pages: number;
  changesets: number;
  lastActivity: Date | null;
  owner: string | null;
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
  workspaceOwner: string | null;
};

export type DashboardData = {
  workspaces: DashboardWorkspace[];
  totals: { workspaces: number; pages: number; pending: number; rfcsWaiting: number; changesets: number };
};

export type WorkspaceDetail = {
  workspace: Workspace;
  role: Role;
  pages: number;
  changesets: number;
  pendingCount: number;
  lastActivity: Date | null;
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

/** Latest changesets across a set of workspaces, with the author label pieces. */
async function changesetFeed(workspaceIds: string[], opts: { limit: number; status?: "pending" }) {
  return db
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
      wsCreatedBy: workspaces.createdBy,
    })
    .from(changesets)
    .innerJoin(workspaces, eq(workspaces.id, changesets.workspaceId))
    .leftJoin(users, eq(users.id, changesets.authorUserId))
    .leftJoin(apiTokens, eq(apiTokens.id, changesets.authorTokenId))
    .where(
      and(
        inArray(changesets.workspaceId, workspaceIds),
        isNull(workspaces.deletedAt),
        opts.status ? eq(changesets.status, opts.status) : undefined,
      ),
    )
    .orderBy(desc(changesets.createdAt))
    .limit(opts.limit);
}

type FeedRow = Awaited<ReturnType<typeof changesetFeed>>[number];

const ownerCache = new Map<string, string | null>();

async function ownerForWorkspace(workspaceId: string, createdBy: string | null): Promise<string | null> {
  if (ownerCache.has(workspaceId)) return ownerCache.get(workspaceId) ?? null;
  let owner: string | null = null;
  if (createdBy) {
    const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, createdBy)).limit(1);
    if (u?.username) owner = u.username;
  }
  if (!owner) {
    const [m] = await db
      .select({ username: users.username })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(eq(members.workspaceId, workspaceId))
      .limit(1);
    if (m?.username) owner = m.username;
  }
  ownerCache.set(workspaceId, owner);
  return owner;
}

const toItem = async (f: FeedRow & { wsCreatedBy?: string | null }): Promise<PendingItem> => ({
  id: f.id,
  workspaceId: f.workspaceId,
  number: f.number,
  message: f.message,
  status: f.status,
  createdAt: f.createdAt,
  authorLabel: authorLabel(f.email, f.tokenName, f.authorType),
  workspaceName: f.wsName,
  workspaceSlug: f.wsSlug,
  workspaceOwner: await ownerForWorkspace(f.workspaceId, (f as { wsCreatedBy?: string | null }).wsCreatedBy ?? null),
});

/** Everything the /[username] dashboard shows, scoped to the workspaces this user belongs to. */
export async function getDashboard(userId: string): Promise<DashboardData> {
  const rows = await db
    .select({ ws: workspaces, role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(eq(members.userId, userId), isNull(workspaces.deletedAt)))
    .orderBy(asc(workspaces.name));

  const base: DashboardWorkspace[] = await Promise.all(
    rows.map(async (r) => ({ ...r.ws, role: r.role, pending: 0, rfcsWaiting: 0, pages: 0, changesets: 0, lastActivity: null as Date | null, owner: await ownerForWorkspace(r.ws.id, r.ws.createdBy) })),
  );
  if (!base.length) return { workspaces: [], totals: { workspaces: 0, pages: 0, pending: 0, rfcsWaiting: 0, changesets: 0 } };

  const ids = base.map((w) => w.id);
  const byId = new Map(base.map((w) => [w.id, w]));

  const [csAgg, pageAgg, rfcAgg] = await Promise.all([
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
      .select({ workspaceId: reviewDocuments.workspaceId, n: sql<number>`count(*)::int` })
      .from(reviewDocuments)
      .where(and(inArray(reviewDocuments.workspaceId, ids), eq(reviewDocuments.status, "submitted")))
      .groupBy(reviewDocuments.workspaceId),
  ]);
  for (const r of rfcAgg) {
    const w = byId.get(r.workspaceId);
    if (w) w.rfcsWaiting = r.n;
  }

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

  return {
    workspaces: base,
    totals: {
      workspaces: base.length,
      pages: base.reduce((n, w) => n + w.pages, 0),
      pending: base.filter((w) => roleAtLeast(w.role, "reviewer")).reduce((n, w) => n + w.pending, 0),
      rfcsWaiting: base.filter((w) => roleAtLeast(w.role, "reviewer")).reduce((n, w) => n + w.rfcsWaiting, 0),
      changesets: base.reduce((n, w) => n + w.changesets, 0),
    },
  };
}

/** One workspace's detail for /[username]/[workspace]. Null when the user is not a member. */
export async function getWorkspaceDetail(userId: string, slug: string): Promise<WorkspaceDetail | null> {
  const [row] = await db
    .select({ ws: workspaces, role: members.role })
    .from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(eq(members.userId, userId), eq(workspaces.slug, slug), isNull(workspaces.deletedAt)))
    .limit(1);
  if (!row) return null;

  const id = row.ws.id;
  const canReview = roleAtLeast(row.role, "reviewer");

  const [csAgg, pageAgg, recent, pending] = await Promise.all([
    db
      .select({
        total: sql<number>`count(*)::int`,
        pending: sql<number>`count(*) filter (where ${changesets.status} = 'pending')::int`,
        last: sql<Date | string | null>`max(${changesets.createdAt})`,
      })
      .from(changesets)
      .where(eq(changesets.workspaceId, id)),
    db
      .select({
        total: sql<number>`count(*)::int`,
        last: sql<Date | string | null>`max(${pages.updatedAt})`,
      })
      .from(pages)
      .where(and(eq(pages.workspaceId, id), isNull(pages.deletedAt))),
    changesetFeed([id], { limit: 12 }),
    canReview ? changesetFeed([id], { limit: 12, status: "pending" }) : Promise.resolve([]),
  ]);

  const cs = csAgg[0];
  const lastChange = toDate(cs?.last ?? null);
  const lastPage = toDate(pageAgg[0]?.last ?? null);

  return {
    workspace: row.ws,
    role: row.role,
    pages: pageAgg[0]?.total ?? 0,
    changesets: cs?.total ?? 0,
    pendingCount: cs?.pending ?? 0,
    lastActivity: lastChange && lastPage ? (lastChange > lastPage ? lastChange : lastPage) : lastChange ?? lastPage,
    pending: await Promise.all(pending.map(toItem)),
    recent: await Promise.all(recent.map(toItem)),
  };
}

/** Pending changesets the user can decide, across every workspace they review. Used by the header badge. */
export async function countPendingReviews(userId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(changesets)
    .innerJoin(members, eq(members.workspaceId, changesets.workspaceId))
    .innerJoin(workspaces, eq(workspaces.id, changesets.workspaceId))
    .where(
      and(
        eq(changesets.status, "pending"),
        eq(members.userId, userId),
        inArray(members.role, ["owner", "admin", "reviewer"]),
        isNull(workspaces.deletedAt),
      ),
    );
  return r?.n ?? 0;
}
