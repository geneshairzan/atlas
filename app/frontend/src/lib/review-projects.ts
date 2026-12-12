import "server-only";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { db } from "@/db";
import { apiTokens, reviewAccess, reviewDocuments, reviewMembers, reviewProjects, reviewRoleEnum, users, type ReviewProject, type ReviewRole, type User } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { recordAudit, type Actor } from "@/lib/audit";
import { getSessionUser } from "@/lib/auth";
import { newApiToken } from "@/lib/crypto";
import { EMAIL_RE, normalizeEmail } from "@/lib/invites";
import type { RequestMeta } from "@/lib/request";
import { validateWorkspaceSlug } from "@/lib/slug";

/**
 * Review projects: the scope of ATLAS Review. Separate from document workspaces (own members, roles and tokens).
 * Always private: only members and project tokens (or members' user-level keys) see anything.
 */

export const REVIEW_ROLES = reviewRoleEnum.enumValues;
const RANK: Record<ReviewRole, number> = { viewer: 1, reviewer: 2, owner: 3 };
export const reviewRoleAtLeast = (role: ReviewRole | null | undefined, min: ReviewRole) => !!role && RANK[role] >= RANK[min];
export const isReviewRole = (r: string): r is ReviewRole => (REVIEW_ROLES as readonly string[]).includes(r);

export async function findReviewProject(slug: string): Promise<ReviewProject | null> {
  const [p] = await db.select().from(reviewProjects).where(eq(reviewProjects.slug, slug)).limit(1);
  return p ?? null;
}

export async function getReviewRole(projectId: string, userId: string): Promise<ReviewRole | null> {
  const [m] = await db
    .select({ role: reviewAccess.role })
    .from(reviewAccess)
    .where(and(eq(reviewAccess.projectId, projectId), eq(reviewAccess.userId, userId)))
    .limit(1);
  return m?.role ?? null;
}

/** Web pages and server actions: signed-in member of at least `minRole`, else login redirect or 404 (existence not revealed). */
export async function requireReviewAccess(slug: string, minRole: ReviewRole = "viewer", restPath = "") {
  const user = await getSessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/review/${slug}${restPath ? `/${restPath}` : ""}`)}`);
  const project = await findReviewProject(slug);
  const role = project ? await getReviewRole(project.id, user.id) : null;
  if (!project || !reviewRoleAtLeast(role, minRole)) notFound();
  return { project, user, role: role! };
}

/** Projects the user can access (member, or member of the linked workspace), with the number of documents waiting for a decision. */
export async function listUserProjects(userId: string) {
  return db
    .select({
      project: reviewProjects,
      role: reviewAccess.role,
      waiting: sql<number>`(select count(*)::int from review_documents d where d.project_id = review_projects.id and d.status = 'submitted')`,
    })
    .from(reviewAccess)
    .innerJoin(reviewProjects, eq(reviewProjects.id, reviewAccess.projectId))
    .where(eq(reviewAccess.userId, userId))
    .orderBy(asc(reviewProjects.name));
}

/** Submitted documents across every project where the user can decide (owner or reviewer). */
export async function countWaitingReviews(userId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reviewDocuments)
    .innerJoin(reviewAccess, eq(reviewAccess.projectId, reviewDocuments.projectId))
    .where(and(eq(reviewAccess.userId, userId), inArray(reviewAccess.role, ["owner", "reviewer"]), eq(reviewDocuments.status, "submitted")));
  return r?.n ?? 0;
}

const userActorOf = (u: User): Actor => ({ type: "user", id: u.id, label: u.email });

export async function createReviewProject(user: User, input: { slug: string; name: string }, meta?: RequestMeta) {
  const slug = input.slug.trim().toLowerCase();
  const name = input.name.trim() || slug;
  const bad = validateWorkspaceSlug(slug);
  if (bad) throw new ApiError(400, "invalid", bad);
  if (name.length > 100) throw new ApiError(400, "invalid", "Name is too long (max 100 characters).");
  try {
    return await db.transaction(async (tx) => {
      const [p] = await tx.insert(reviewProjects).values({ slug, name, createdBy: user.id }).returning();
      await tx.insert(reviewMembers).values({ projectId: p.id, userId: user.id, role: "owner" });
      await recordAudit({ workspaceId: null, actor: userActorOf(user), action: "review_project.create", entityType: "review_project", entityId: p.id, after: { slug, name }, meta }, tx);
      return p;
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "23505" || (e as { cause?: { code?: string } })?.cause?.code === "23505")
      throw new ApiError(409, "conflict", "A review project with this slug already exists.");
    throw e;
  }
}

export async function updateReviewProject(p: ReviewProject, by: User, patch: { name?: string; allowSelfApproval?: boolean }, meta?: RequestMeta) {
  const name = patch.name?.trim();
  if (name !== undefined && (!name || name.length > 100)) throw new ApiError(400, "invalid", "Name is required (max 100 characters).");
  const [u] = await db.update(reviewProjects).set({ name, allowSelfApproval: patch.allowSelfApproval }).where(eq(reviewProjects.id, p.id)).returning();
  await recordAudit({ workspaceId: null, actor: userActorOf(by), action: "review_project.update", entityType: "review_project", entityId: p.id, before: { name: p.name, allowSelfApproval: p.allowSelfApproval }, after: { name: u.name, allowSelfApproval: u.allowSelfApproval }, meta });
  return u;
}

export async function listReviewMembers(projectId: string) {
  return db
    .select({ userId: users.id, email: users.email, name: users.name, username: users.username, role: reviewMembers.role })
    .from(reviewMembers)
    .innerJoin(users, eq(users.id, reviewMembers.userId))
    .where(eq(reviewMembers.projectId, projectId))
    .orderBy(asc(users.email));
}

// shortcut: only people who have signed in to ATLAS once can be added (no email invites), add invites if teams need them.
export async function addReviewMember(p: ReviewProject, by: User, emailInput: string, role: ReviewRole, meta?: RequestMeta) {
  const email = normalizeEmail(emailInput);
  if (!EMAIL_RE.test(email)) throw new ApiError(400, "invalid", "Enter a valid email.");
  const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  if (!u) throw new ApiError(404, "not_found", "No ATLAS user with this email. They must sign in to ATLAS once first.");
  if (await getReviewRole(p.id, u.id)) throw new ApiError(409, "conflict", "This person is already a member.");
  await db.insert(reviewMembers).values({ projectId: p.id, userId: u.id, role });
  await recordAudit({ workspaceId: null, actor: userActorOf(by), action: "review_member.add", entityType: "review_project", entityId: p.id, after: { project: p.slug, email, role }, meta });
}

async function assertOwnerRemains(projectId: string, leavingUserId: string) {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reviewMembers)
    .where(and(eq(reviewMembers.projectId, projectId), eq(reviewMembers.role, "owner"), ne(reviewMembers.userId, leavingUserId)));
  if (!r?.n) throw new ApiError(400, "invalid", "A project needs at least one owner.");
}

export async function setReviewMemberRole(p: ReviewProject, by: User, userId: string, role: ReviewRole, meta?: RequestMeta) {
  const before = await getReviewRole(p.id, userId);
  if (!before) throw new ApiError(404, "not_found", "Member not found.");
  if (before === "owner" && role !== "owner") await assertOwnerRemains(p.id, userId);
  await db.update(reviewMembers).set({ role }).where(and(eq(reviewMembers.projectId, p.id), eq(reviewMembers.userId, userId)));
  await recordAudit({ workspaceId: null, actor: userActorOf(by), action: "review_member.role", entityType: "review_project", entityId: p.id, before: { userId, role: before }, after: { project: p.slug, userId, role }, meta });
}

export async function removeReviewMember(p: ReviewProject, by: User, userId: string, meta?: RequestMeta) {
  const before = await getReviewRole(p.id, userId);
  if (!before) throw new ApiError(404, "not_found", "Member not found.");
  if (before === "owner") await assertOwnerRemains(p.id, userId);
  await db.delete(reviewMembers).where(and(eq(reviewMembers.projectId, p.id), eq(reviewMembers.userId, userId)));
  await recordAudit({ workspaceId: null, actor: userActorOf(by), action: "review_member.remove", entityType: "review_project", entityId: p.id, before: { project: p.slug, userId, role: before }, meta });
}

export async function listProjectTokens(projectId: string) {
  return db.select().from(apiTokens).where(eq(apiTokens.reviewProjectId, projectId)).orderBy(asc(apiTokens.createdAt));
}

/** Project token: reaches this review project only. Returns the raw token once. */
export async function createProjectToken(p: ReviewProject, by: User, name: string, scopes: string[], meta?: RequestMeta) {
  name = name.trim();
  if (!name || name.length > 60) throw new ApiError(400, "invalid", "Name is required (up to 60 characters).");
  scopes = ["read", "write"].filter((s) => scopes.includes(s));
  if (!scopes.length) throw new ApiError(400, "invalid", "Choose at least one scope.");
  if (!scopes.includes("read")) scopes.unshift("read");
  const t = newApiToken();
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(apiTokens).values({ reviewProjectId: p.id, name, tokenHash: t.hash, prefix: t.prefix, scopes, createdBy: by.id }).returning();
    await recordAudit({ workspaceId: null, actor: userActorOf(by), action: "token.create", entityType: "api_token", entityId: row.id, after: { project: p.slug, name, prefix: t.prefix, scopes }, meta }, tx);
  });
  return t.raw;
}

export async function revokeProjectToken(p: ReviewProject, by: User, id: string, meta?: RequestMeta) {
  const [row] = await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.id, id), eq(apiTokens.reviewProjectId, p.id), isNull(apiTokens.revokedAt)))
    .returning();
  if (!row) throw new ApiError(404, "not_found", "Token not found or already revoked.");
  await recordAudit({ workspaceId: null, actor: userActorOf(by), action: "token.revoke", entityType: "api_token", entityId: row.id, before: { project: p.slug, name: row.name, prefix: row.prefix }, meta });
}
