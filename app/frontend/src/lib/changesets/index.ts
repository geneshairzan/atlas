import "server-only";
import { z } from "zod";
import { and, asc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import {
  apiTokens,
  attachments,
  changesetOps,
  changesets,
  groups,
  pages,
  revisions,
  users,
  workspaces,
  type Changeset,
  type ChangesetOp,
  type User,
  type Workspace,
} from "@/db/schema";
import { ApiError, getRole, roleAtLeast, type ApiAuth } from "@/lib/access";
import { recordAudit, type Actor } from "@/lib/audit";
import type { RequestMeta } from "@/lib/request";
import { parsePagePath, validatePathSegment, isSystemSegment } from "@/lib/slug";
import { sha256 } from "@/lib/crypto";
import { MAX_CONTENT_CHARS, attachmentRefs, deriveTitle, splitFrontmatter } from "./content";

export { deriveTitle, splitFrontmatter, attachmentRefs } from "./content";

// ---------------------------------------------------------------------------
// Input contract
// ---------------------------------------------------------------------------

const pagePath = z.string().min(1).max(200);
const groupSlug = z.string().min(1).max(80);
const revId = z.uuid();

const OpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("upsert"), path: pagePath, content: z.string().max(MAX_CONTENT_CHARS), base_revision: revId.nullable() }),
  z.object({ op: z.literal("delete"), path: pagePath, base_revision: revId }),
  z.object({ op: z.literal("move"), path: pagePath, new_path: pagePath, base_revision: revId }),
  z.object({ op: z.literal("group.create"), group: groupSlug, name: z.string().trim().min(1).max(120), description: z.string().max(2000).optional() }),
  z.object({
    op: z.literal("group.rename"),
    group: groupSlug,
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).optional(),
    new_group: groupSlug.optional(),
  }),
  z.object({ op: z.literal("group.delete"), group: groupSlug }),
]);

const SubmitSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  ops: z.array(OpSchema).min(1).max(500),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

export type OpInput = z.infer<typeof OpSchema>;
export type SubmitInput = { message: string; ops: OpInput[]; idempotencyKey?: string };

export type SubmitResult = {
  changeset: Changeset;
  revisions: { path: string; revision_id: string; number: number }[];
  /** true when an existing changeset was returned for a repeated Idempotency-Key */
  replayed?: boolean;
};

export type FileChange = {
  seq: number;
  op: OpInput["op"];
  kind: "added" | "modified" | "deleted" | "moved" | "group";
  path: string | null;
  newPath: string | null;
  group: string | null;
  oldContent: string | null;
  newContent: string | null;
  baseRevisionId: string | null;
  liveRevisionId: string | null;
  stale: boolean;
  summary?: string;
};

export type Conflict = { seq: number; path?: string; group?: string; expected: string | null; current: string | null; reason: string };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ROLLBACK = Symbol("rollback");

function zodToApiError(err: z.ZodError): ApiError {
  return new ApiError(
    400,
    "invalid",
    "Invalid changeset",
    err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
  );
}

/** Groups touched by an op (null = root). */
function opGroups(op: OpInput): (string | null)[] {
  switch (op.op) {
    case "upsert":
    case "delete":
      return [parsePagePath(op.path)?.group ?? null];
    case "move":
      return [parsePagePath(op.path)?.group ?? null, parsePagePath(op.new_path)?.group ?? null];
    case "group.create":
    case "group.delete":
      return [op.group];
    case "group.rename":
      return op.new_group ? [op.group, op.new_group] : [op.group];
  }
}

/** Path and slug validation that does not need the database. Throws 400. */
function staticCheck(ops: OpInput[]) {
  const seen = new Map<string, number>();
  const claim = (path: string, seq: number) => {
    if (seen.has(path))
      throw new ApiError(400, "invalid", `Path '${path}' is used by more than one operation (ops ${seen.get(path)} and ${seq})`, { seq, path });
    seen.set(path, seq);
  };
  ops.forEach((op, seq) => {
    if (op.op === "upsert" || op.op === "delete" || op.op === "move") {
      if (!parsePagePath(op.path)) throw new ApiError(400, "invalid_path", `Invalid page path '${op.path}'`, { seq, path: op.path });
      const first = op.path.split("/")[0];
      if (isSystemSegment(first)) throw new ApiError(400, "invalid_path", `Path '${op.path}' is reserved for workspace pages`, { seq, path: op.path });
      claim(op.path, seq);
    }
    if (op.op === "move") {
      if (!parsePagePath(op.new_path)) throw new ApiError(400, "invalid_path", `Invalid page path '${op.new_path}'`, { seq, path: op.new_path });
      const first = op.new_path.split("/")[0];
      if (isSystemSegment(first)) throw new ApiError(400, "invalid_path", `Path '${op.new_path}' is reserved for workspace pages`, { seq, path: op.new_path });
      claim(op.new_path, seq);
    }
    if (op.op.startsWith("group.")) {
      const g = (op as { group: string }).group;
      const err = validatePathSegment(g);
      if (err) throw new ApiError(400, "invalid_group", `Invalid group slug '${g}': ${err}`, { seq, group: g });
      if (isSystemSegment(g)) throw new ApiError(400, "invalid_group", `Group slug '${g}' is reserved for workspace pages`, { seq, group: g });
      if (op.op === "group.rename" && op.new_group) {
        const e2 = validatePathSegment(op.new_group);
        if (e2) throw new ApiError(400, "invalid_group", `Invalid group slug '${op.new_group}': ${e2}`, { seq, group: op.new_group });
        if (isSystemSegment(op.new_group)) throw new ApiError(400, "invalid_group", `Group slug '${op.new_group}' is reserved for workspace pages`, { seq, group: op.new_group });
      }
    }
    if (op.op === "upsert") splitFrontmatter(op.content, op.path);
  });
}

function opToRow(op: OpInput, changesetId: string, seq: number): typeof changesetOps.$inferInsert {
  const base = { changesetId, seq, op: op.op };
  switch (op.op) {
    case "upsert":
      return { ...base, path: op.path, content: op.content, baseRevisionId: op.base_revision };
    case "delete":
      return { ...base, path: op.path, baseRevisionId: op.base_revision };
    case "move":
      return { ...base, path: op.path, newPath: op.new_path, baseRevisionId: op.base_revision };
    case "group.create":
      return { ...base, groupSlug: op.group, meta: { name: op.name, description: op.description ?? "" } };
    case "group.rename":
      return { ...base, groupSlug: op.group, meta: { name: op.name, description: op.description, new_group: op.new_group } };
    case "group.delete":
      return { ...base, groupSlug: op.group };
  }
}

export function rowToOp(r: ChangesetOp): OpInput {
  const m = (r.meta ?? {}) as Record<string, string | undefined>;
  switch (r.op) {
    case "upsert":
      return { op: "upsert", path: r.path!, content: r.content ?? "", base_revision: r.baseRevisionId };
    case "delete":
      return { op: "delete", path: r.path!, base_revision: r.baseRevisionId! };
    case "move":
      return { op: "move", path: r.path!, new_path: r.newPath!, base_revision: r.baseRevisionId! };
    case "group.create":
      return { op: "group.create", group: r.groupSlug!, name: m.name ?? r.groupSlug!, description: m.description ?? "" };
    case "group.rename":
      return { op: "group.rename", group: r.groupSlug!, name: m.name, description: m.description, new_group: m.new_group };
    case "group.delete":
      return { op: "group.delete", group: r.groupSlug! };
  }
}

/**
 * Pages and folders share URLs ("g/a" vs "g/a/..."), so one path cannot be both.
 * Returns a conflict reason, or null when `path` is free of page/folder clashes.
 */
async function folderClash(tx: Tx, workspaceId: string, path: string, except?: string): Promise<string | null> {
  const parts = path.split("/");
  const ancestors = parts.slice(1, -1).map((_, i) => parts.slice(0, i + 2).join("/")).filter((a) => a !== except);
  if (ancestors.length) {
    const [hit] = await tx
      .select({ path: pages.path })
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), inArray(pages.path, ancestors), isNull(pages.deletedAt)))
      .limit(1);
    if (hit) return `folder '${hit.path}' is already a page (move it to '${hit.path}/index' first)`;
  }
  if (parts.length >= 2 && parts.at(-1) !== "index") {
    const [hit] = await tx
      .select({ path: pages.path })
      .from(pages)
      .where(and(eq(pages.workspaceId, workspaceId), sql`${pages.path} like ${`${path}/%`}`, except ? ne(pages.path, except) : undefined, isNull(pages.deletedAt)))
      .limit(1);
    if (hit) return `'${path}' is already a folder (use '${path}/index' for its landing page)`;
  }
  return null;
}

/** Fallback title for an untitled landing: group name for "g/index", folder name for "g/f/index", workspace name for "index". */
function landingFallback(path: string, slug: string, groupName: string | null, wsName: string): string | undefined {
  if (slug !== "index") return undefined;
  const parts = path.split("/");
  if (parts.length > 2) return parts[parts.length - 2].replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
  return groupName ?? wsName;
}

async function findLivePage(tx: Tx, workspaceId: string, path: string) {
  const [p] = await tx
    .select()
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), eq(pages.path, path), isNull(pages.deletedAt)))
    .limit(1);
  return p ?? null;
}

async function findGroup(tx: Tx, workspaceId: string, slug: string) {
  const [g] = await tx.select().from(groups).where(and(eq(groups.workspaceId, workspaceId), eq(groups.slug, slug))).limit(1);
  return g ?? null;
}

async function revisionContent(tx: Tx, revisionId: string | null): Promise<string> {
  if (!revisionId) return "";
  const [r] = await tx.select({ content: revisions.content }).from(revisions).where(eq(revisions.id, revisionId)).limit(1);
  return r?.content ?? "";
}

async function nextRevisionNumber(tx: Tx, pageId: string): Promise<number> {
  const [r] = await tx
    .select({ n: sql<number>`coalesce(max(${revisions.number}), 0)::int` })
    .from(revisions)
    .where(eq(revisions.pageId, pageId));
  return (r?.n ?? 0) + 1;
}

const refRev = (path: string, revisionId: string | null) => ({ path, revision_id: revisionId });

type AppliedRevision = SubmitResult["revisions"][number];

/**
 * Apply ops in order against the current state inside `tx`.
 * Collects base-revision conflicts and throws one 409 with all of them.
 * Other problems (missing group for a page) throw 400 immediately.
 */
async function runOps(tx: Tx, ws: Workspace, changesetId: string, ops: OpInput[], actor: Actor, meta?: RequestMeta): Promise<AppliedRevision[]> {
  const conflicts: Conflict[] = [];
  const out: AppliedRevision[] = [];
  const linked = new Set<string>();
  const now = new Date();
  const audit = (action: string, entityType: string, entityId: string | null, before: unknown, after: unknown) =>
    recordAudit({ workspaceId: ws.id, actor, action, entityType, entityId, before, after, changesetId, meta }, tx);

  const groupFor = async (seq: number, slug: string | null) => {
    if (!slug) return null;
    const g = await findGroup(tx, ws.id, slug);
    if (!g) throw new ApiError(400, "group_not_found", `Group '${slug}' does not exist (create it with group.create first)`, { seq, group: slug });
    return g;
  };

  for (const [seq, op] of ops.entries()) {
    switch (op.op) {
      case "upsert": {
        const parsed = parsePagePath(op.path)!;
        const live = await findLivePage(tx, ws.id, op.path);
        const current = live?.headRevisionId ?? null;
        if (op.base_revision !== current) {
          conflicts.push({
            seq,
            path: op.path,
            expected: op.base_revision,
            current,
            reason: op.base_revision === null ? "page already exists" : current === null ? "page does not exist" : "page changed since base revision",
          });
          continue;
        }
        const group = await groupFor(seq, parsed.group);
        const clash = live ? null : await folderClash(tx, ws.id, op.path);
        if (clash) {
          conflicts.push({ seq, path: op.path, expected: null, current: null, reason: clash });
          continue;
        }
        const fallback = landingFallback(op.path, parsed.slug, group?.name ?? null, ws.name);
        const title = deriveTitle(op.content, parsed.slug, fallback, op.path);
        let pageId: string;
        let number = 1;
        if (!live) {
          const [p] = await tx
            .insert(pages)
            .values({ workspaceId: ws.id, groupId: group?.id ?? null, slug: parsed.slug, path: op.path, title })
            .returning({ id: pages.id });
          pageId = p.id;
        } else {
          pageId = live.id;
          number = await nextRevisionNumber(tx, pageId);
        }
        const [rev] = await tx
          .insert(revisions)
          .values({ pageId, changesetId, number, path: op.path, title, content: op.content, contentHash: sha256(op.content) })
          .returning({ id: revisions.id });
        await tx.update(pages).set({ headRevisionId: rev.id, title, updatedAt: now }).where(eq(pages.id, pageId));
        await audit(live ? "page.update" : "page.create", "page", pageId, live ? refRev(op.path, current) : null, {
          ...refRev(op.path, rev.id),
          number,
          title,
        });
        attachmentRefs(op.content).forEach((id) => linked.add(id));
        out.push({ path: op.path, revision_id: rev.id, number });
        break;
      }
      case "delete": {
        const live = await findLivePage(tx, ws.id, op.path);
        const current = live?.headRevisionId ?? null;
        if (!live || current !== op.base_revision) {
          conflicts.push({ seq, path: op.path, expected: op.base_revision, current, reason: live ? "page changed since base revision" : "page does not exist" });
          continue;
        }
        const content = await revisionContent(tx, current);
        const number = await nextRevisionNumber(tx, live.id);
        const [rev] = await tx
          .insert(revisions)
          .values({ pageId: live.id, changesetId, number, path: op.path, title: live.title, content, contentHash: sha256(content), deleted: true })
          .returning({ id: revisions.id });
        await tx.update(pages).set({ headRevisionId: rev.id, deletedAt: now, updatedAt: now }).where(eq(pages.id, live.id));
        await audit("page.delete", "page", live.id, refRev(op.path, current), { ...refRev(op.path, rev.id), number, deleted: true });
        out.push({ path: op.path, revision_id: rev.id, number });
        break;
      }
      case "move": {
        const live = await findLivePage(tx, ws.id, op.path);
        const current = live?.headRevisionId ?? null;
        if (!live || current !== op.base_revision) {
          conflicts.push({ seq, path: op.path, expected: op.base_revision, current, reason: live ? "page changed since base revision" : "page does not exist" });
          continue;
        }
        const target = await findLivePage(tx, ws.id, op.new_path);
        if (target) {
          conflicts.push({ seq, path: op.new_path, expected: null, current: target.headRevisionId, reason: "target path already exists" });
          continue;
        }
        const parsed = parsePagePath(op.new_path)!;
        const group = await groupFor(seq, parsed.group);
        const clash = await folderClash(tx, ws.id, op.new_path, op.path);
        if (clash) {
          conflicts.push({ seq, path: op.new_path, expected: null, current: null, reason: clash });
          continue;
        }
        const content = await revisionContent(tx, current);
        const fallback = landingFallback(op.new_path, parsed.slug, group?.name ?? null, ws.name);
        const title = deriveTitle(content, parsed.slug, fallback, op.new_path);
        const number = await nextRevisionNumber(tx, live.id);
        const [rev] = await tx
          .insert(revisions)
          .values({ pageId: live.id, changesetId, number, path: op.new_path, title, content, contentHash: sha256(content) })
          .returning({ id: revisions.id });
        await tx
          .update(pages)
          .set({ path: op.new_path, slug: parsed.slug, groupId: group?.id ?? null, title, headRevisionId: rev.id, updatedAt: now })
          .where(eq(pages.id, live.id));
        await audit("page.move", "page", live.id, refRev(op.path, current), { ...refRev(op.new_path, rev.id), number });
        out.push({ path: op.new_path, revision_id: rev.id, number });
        break;
      }
      case "group.create": {
        const existing = await findGroup(tx, ws.id, op.group);
        if (existing) {
          conflicts.push({ seq, group: op.group, expected: null, current: existing.id, reason: "group already exists" });
          continue;
        }
        const [pos] = await tx
          .select({ n: sql<number>`coalesce(max(${groups.position}), -1)::int` })
          .from(groups)
          .where(eq(groups.workspaceId, ws.id));
        const [g] = await tx
          .insert(groups)
          .values({ workspaceId: ws.id, slug: op.group, name: op.name, description: op.description ?? "", position: (pos?.n ?? -1) + 1 })
          .returning();
        await audit("group.create", "group", g.id, null, { slug: g.slug, name: g.name, description: g.description });
        break;
      }
      case "group.rename": {
        const g = await findGroup(tx, ws.id, op.group);
        if (!g) {
          conflicts.push({ seq, group: op.group, expected: "exists", current: null, reason: "group does not exist" });
          continue;
        }
        if (op.new_group && op.new_group !== g.slug) {
          const clash = await findGroup(tx, ws.id, op.new_group);
          if (clash) {
            conflicts.push({ seq, group: op.new_group, expected: null, current: clash.id, reason: "target group already exists" });
            continue;
          }
        }
        const newSlug = op.new_group ?? g.slug;
        const next = { slug: newSlug, name: op.name ?? g.name, description: op.description ?? g.description };
        await tx.update(groups).set(next).where(eq(groups.id, g.id));
        if (newSlug !== g.slug) {
          // Live pages follow the group. History keeps the old paths on old revisions.
          await tx
            .update(pages)
            .set({ path: sql`${newSlug} || substr(${pages.path}, ${g.slug.length + 1}::int)`, updatedAt: now })
            .where(and(eq(pages.groupId, g.id), isNull(pages.deletedAt)));
        }
        await audit("group.rename", "group", g.id, { slug: g.slug, name: g.name, description: g.description }, next);
        break;
      }
      case "group.delete": {
        const g = await findGroup(tx, ws.id, op.group);
        if (!g) {
          conflicts.push({ seq, group: op.group, expected: "exists", current: null, reason: "group does not exist" });
          continue;
        }
        const [cnt] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(pages)
          .where(and(eq(pages.groupId, g.id), isNull(pages.deletedAt)));
        if ((cnt?.n ?? 0) > 0) {
          conflicts.push({ seq, group: op.group, expected: "empty", current: `${cnt.n} pages`, reason: "group is not empty" });
          continue;
        }
        // Deleted pages keep their path text; detach them so the group row can go.
        await tx.update(pages).set({ groupId: null }).where(eq(pages.groupId, g.id));
        await tx.delete(groups).where(eq(groups.id, g.id));
        await audit("group.delete", "group", g.id, { slug: g.slug, name: g.name, description: g.description }, null);
        break;
      }
    }
  }

  if (conflicts.length) throw new ApiError(409, "conflict", `${conflicts.length} operation(s) conflict with the current workspace state`, conflicts);

  if (linked.size) {
    await tx
      .update(attachments)
      .set({ firstLinkedAt: now })
      .where(and(eq(attachments.workspaceId, ws.id), inArray(attachments.id, [...linked]), isNull(attachments.firstLinkedAt)));
  }
  return out;
}

async function lockWorkspace(tx: Tx, workspaceId: string): Promise<Workspace> {
  const [w] = await tx.select().from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
  if (!w || w.deletedAt) throw new ApiError(404, "not_found", "Workspace not found");
  return w;
}

async function revisionsOf(tx: Tx | typeof db, changesetId: string): Promise<AppliedRevision[]> {
  const rows = await tx
    .select({ path: revisions.path, revision_id: revisions.id, number: revisions.number })
    .from(revisions)
    .where(eq(revisions.changesetId, changesetId))
    .orderBy(asc(revisions.createdAt));
  return rows;
}

/** Actor that authored a changeset (used for page events applied on approval). */
async function authorActor(tx: Tx, cs: Changeset): Promise<Actor> {
  if (cs.authorType === "token" && cs.authorTokenId) {
    const [t] = await tx.select({ id: apiTokens.id, name: apiTokens.name }).from(apiTokens).where(eq(apiTokens.id, cs.authorTokenId)).limit(1);
    if (t) return { type: "token", id: t.id, label: `token:${t.name}` };
  }
  if (cs.authorType === "user" && cs.authorUserId) {
    const [u] = await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, cs.authorUserId)).limit(1);
    if (u) return { type: "user", id: u.id, label: u.email };
  }
  return { type: "system", label: "deleted-author" };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Validate, then apply now or store pending.
 * Pending when workspace.requireReview AND actor is a token.
 * Human members with role >= admin apply immediately. Others: 403.
 */
export async function submitChangeset(ws: Workspace, actor: Actor, input: SubmitInput, meta?: RequestMeta, auth?: ApiAuth): Promise<SubmitResult> {
  const parsed = SubmitSchema.safeParse(input);
  if (!parsed.success) throw zodToApiError(parsed.error);
  const { message, ops, idempotencyKey } = parsed.data;
  staticCheck(ops);

  let authorTokenId: string | null = null;
  let authorUserId: string | null = null;
  if (actor.type === "token") {
    const token =
      auth?.kind === "token" && auth.token.id === actor.id
        ? auth.token
        : (await db.select().from(apiTokens).where(eq(apiTokens.id, actor.id)).limit(1))[0];
    if (!token || token.revokedAt) throw new ApiError(401, "unauthorized", "Invalid token");
    if (!token.scopes.includes("write")) throw new ApiError(403, "forbidden", "Token lacks 'write' scope");
    if (token.workspaceId) {
      // Workspace token: bound to one workspace and optionally to some groups.
      if (token.workspaceId !== ws.id) throw new ApiError(401, "unauthorized", "Invalid token");
      if (token.groupScope) {
        for (const [seq, op] of ops.entries())
          for (const g of opGroups(op))
            if (!token.groupScope.includes(g ?? ""))
              throw new ApiError(403, "group_forbidden", `Token may not write to ${g ? `group '${g}'` : "the workspace root"}`, { seq, group: g });
      }
    } else {
      // User-level key: every workspace its owner can administer.
      if (!token.userId) throw new ApiError(401, "unauthorized", "Invalid token");
      const role = auth?.kind === "token" && auth.token.id === token.id ? auth.role : await getRole(ws.id, token.userId);
      if (!roleAtLeast(role, "admin")) throw new ApiError(403, "forbidden", "Your role in this workspace cannot write with a key");
    }
    authorTokenId = token.id;
  } else if (actor.type === "user") {
    const role = await getRole(ws.id, actor.id);
    if (!roleAtLeast(role, "admin")) throw new ApiError(403, "forbidden", "Only workspace admins can write directly; agents write with an API token");
    authorUserId = actor.id;
  }

  return db.transaction(async (tx) => {
    const w = await lockWorkspace(tx, ws.id);

    if (idempotencyKey) {
      const [existing] = await tx
        .select()
        .from(changesets)
        .where(and(eq(changesets.workspaceId, w.id), eq(changesets.idempotencyKey, idempotencyKey)))
        .limit(1);
      if (existing) return { changeset: existing, revisions: await revisionsOf(tx, existing.id), replayed: true };
    }

    const pending = actor.type === "token" && w.requireReview;
    const [{ n }] = await tx
      .select({ n: sql<number>`coalesce(max(${changesets.number}), 0)::int + 1` })
      .from(changesets)
      .where(eq(changesets.workspaceId, w.id));
    const [cs] = await tx
      .insert(changesets)
      .values({
        workspaceId: w.id,
        number: n,
        authorType: actor.type,
        authorUserId,
        authorTokenId,
        message,
        status: pending ? "pending" : "applied",
        idempotencyKey: idempotencyKey ?? null,
      })
      .returning();
    await tx.insert(changesetOps).values(ops.map((op, seq) => opToRow(op, cs.id, seq)));
    await recordAudit(
      { workspaceId: w.id, actor, action: "changeset.create", entityType: "changeset", entityId: cs.id, after: { number: cs.number, message, status: cs.status, ops: ops.length }, changesetId: cs.id, meta },
      tx,
    );

    if (pending) {
      // Dry run inside a savepoint: same validation as apply, then roll back.
      try {
        await tx.transaction(async (sp) => {
          await runOps(sp, w, cs.id, ops, actor, meta);
          throw ROLLBACK;
        });
      } catch (e) {
        if (e !== ROLLBACK) throw e;
      }
      return { changeset: cs, revisions: [] };
    }

    const revs = await runOps(tx, w, cs.id, ops, actor, meta);
    await recordAudit(
      { workspaceId: w.id, actor, action: "changeset.apply", entityType: "changeset", entityId: cs.id, after: { number: cs.number, revisions: revs.length }, changesetId: cs.id, meta },
      tx,
    );
    return { changeset: cs, revisions: revs };
  });
}

async function loadForDecision(tx: Tx, ws: Workspace, reviewer: User, changesetId: string) {
  const role = await getRole(ws.id, reviewer.id);
  if (!roleAtLeast(role, "reviewer")) throw new ApiError(403, "forbidden", "Reviewer role required");
  const w = await lockWorkspace(tx, ws.id);
  const [cs] = await tx
    .select()
    .from(changesets)
    .where(and(eq(changesets.id, changesetId), eq(changesets.workspaceId, w.id)))
    .for("update");
  if (!cs) throw new ApiError(404, "not_found", "Changeset not found");
  if (cs.status !== "pending") throw new ApiError(409, "invalid_state", `Changeset is ${cs.status}, not pending`);
  return { w, cs };
}

const reviewerActor = (u: User): Actor => ({ type: "user", id: u.id, label: u.email });

/** Reviewer >= "reviewer". Re-checks bases (409 stale). Blocks self-approval unless ws.allowSelfApproval. Applies atomically. */
export async function approveChangeset(ws: Workspace, reviewer: User, changesetId: string, meta?: RequestMeta): Promise<Changeset> {
  return db.transaction(async (tx) => {
    const { w, cs } = await loadForDecision(tx, ws, reviewer, changesetId);
    if (!w.allowSelfApproval) {
      let self = cs.authorType === "user" && cs.authorUserId === reviewer.id;
      if (cs.authorType === "token" && cs.authorTokenId) {
        const [t] = await tx.select({ createdBy: apiTokens.createdBy, userId: apiTokens.userId }).from(apiTokens).where(eq(apiTokens.id, cs.authorTokenId)).limit(1);
        // Workspace tokens belong to their creator; user-level keys belong to their owner.
        self = (t?.userId ?? t?.createdBy) === reviewer.id;
      }
      if (self) throw new ApiError(403, "self_approval", "You cannot approve a changeset written with your own token");
    }
    const opRows = await tx.select().from(changesetOps).where(eq(changesetOps.changesetId, cs.id)).orderBy(asc(changesetOps.seq));
    const author = await authorActor(tx, cs);
    let revs: AppliedRevision[];
    try {
      revs = await runOps(tx, w, cs.id, opRows.map(rowToOp), author, meta);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409)
        throw new ApiError(409, "stale", "The workspace changed since this changeset was written. Reject it or ask the agent to rebase.", e.details);
      throw e;
    }
    const [updated] = await tx
      .update(changesets)
      .set({ status: "applied", decidedBy: reviewer.id, decidedAt: new Date() })
      .where(eq(changesets.id, cs.id))
      .returning();
    const actor = reviewerActor(reviewer);
    await recordAudit({ workspaceId: w.id, actor, action: "changeset.approve", entityType: "changeset", entityId: cs.id, before: { status: "pending" }, after: { status: "applied" }, changesetId: cs.id, meta }, tx);
    await recordAudit({ workspaceId: w.id, actor, action: "changeset.apply", entityType: "changeset", entityId: cs.id, after: { number: cs.number, revisions: revs.length }, changesetId: cs.id, meta }, tx);
    return updated;
  });
}

async function decide(ws: Workspace, reviewer: User, changesetId: string, note: string, status: "rejected" | "changes_requested", meta?: RequestMeta) {
  const reason = (note ?? "").trim();
  if (!reason) throw new ApiError(400, "invalid", "A note is required");
  if (reason.length > 5000) throw new ApiError(400, "invalid", "Note is too long (max 5000 characters)");
  return db.transaction(async (tx) => {
    const { w, cs } = await loadForDecision(tx, ws, reviewer, changesetId);
    const [updated] = await tx
      .update(changesets)
      .set({ status, decidedBy: reviewer.id, decidedAt: new Date(), decisionNote: reason })
      .where(eq(changesets.id, cs.id))
      .returning();
    await recordAudit(
      {
        workspaceId: w.id,
        actor: reviewerActor(reviewer),
        action: status === "rejected" ? "changeset.reject" : "changeset.request_changes",
        entityType: "changeset",
        entityId: cs.id,
        before: { status: "pending" },
        after: { status, note: reason },
        changesetId: cs.id,
        meta,
      },
      tx,
    );
    return updated;
  });
}

export const rejectChangeset = (ws: Workspace, reviewer: User, changesetId: string, note: string, meta?: RequestMeta) =>
  decide(ws, reviewer, changesetId, note, "rejected", meta);

export const requestChanges = (ws: Workspace, reviewer: User, changesetId: string, note: string, meta?: RequestMeta) =>
  decide(ws, reviewer, changesetId, note, "changes_requested", meta);

/** For pending (and rejected / changes requested): diff vs live. For applied: diff vs the revision before. */
export async function previewChangeset(changesetId: string): Promise<FileChange[]> {
  const [cs] = await db.select().from(changesets).where(eq(changesets.id, changesetId)).limit(1);
  if (!cs) throw new ApiError(404, "not_found", "Changeset not found");
  const opRows = await db.select().from(changesetOps).where(eq(changesetOps.changesetId, cs.id)).orderBy(asc(changesetOps.seq));
  const ops = opRows.map(rowToOp);

  const groupSummary = (op: OpInput): string => {
    switch (op.op) {
      case "group.create":
        return `Create group '${op.group}' (${op.name})`;
      case "group.rename": {
        const parts = [op.new_group && op.new_group !== op.group ? `slug -> '${op.new_group}'` : null, op.name ? `name -> '${op.name}'` : null, op.description !== undefined ? "description updated" : null].filter(Boolean);
        return `Change group '${op.group}': ${parts.join(", ") || "no changes"}`;
      }
      case "group.delete":
        return `Delete group '${op.group}'`;
      default:
        return "";
    }
  };
  const groupChange = (seq: number, op: OpInput): FileChange => ({
    seq,
    op: op.op,
    kind: "group",
    path: null,
    newPath: null,
    group: (op as { group: string }).group,
    oldContent: null,
    newContent: null,
    baseRevisionId: null,
    liveRevisionId: null,
    stale: false,
    summary: groupSummary(op),
  });

  if (cs.status === "applied") {
    const revs = await db.select().from(revisions).where(eq(revisions.changesetId, cs.id));
    const prevContent = async (pageId: string, number: number) => {
      if (number <= 1) return null;
      const [p] = await db
        .select({ content: revisions.content, deleted: revisions.deleted })
        .from(revisions)
        .where(and(eq(revisions.pageId, pageId), eq(revisions.number, number - 1)))
        .limit(1);
      return p && !p.deleted ? p.content : null;
    };
    const result: FileChange[] = [];
    for (const [seq, op] of ops.entries()) {
      if (op.op.startsWith("group.")) {
        result.push(groupChange(seq, op));
        continue;
      }
      const target = op.op === "move" ? op.new_path : (op as { path: string }).path;
      const rev = revs.find((r) => r.path === target && (op.op === "delete" ? r.deleted : !r.deleted));
      const base = { seq, op: op.op, group: null, baseRevisionId: (op as { base_revision: string | null }).base_revision, liveRevisionId: rev?.id ?? null, stale: false };
      if (op.op === "upsert") {
        const old = rev ? await prevContent(rev.pageId, rev.number) : null;
        result.push({ ...base, kind: old === null ? "added" : "modified", path: op.path, newPath: null, oldContent: old, newContent: rev?.content ?? op.content });
      } else if (op.op === "delete") {
        result.push({ ...base, kind: "deleted", path: op.path, newPath: null, oldContent: rev?.content ?? null, newContent: null });
      } else if (op.op === "move") {
        const old = rev ? await prevContent(rev.pageId, rev.number) : null;
        result.push({ ...base, kind: "moved", path: op.path, newPath: op.new_path, oldContent: old, newContent: rev?.content ?? old });
      }
    }
    return result;
  }

  // Not applied: compare against live state.
  const liveFor = async (path: string) => {
    const rows = await db
      .select({ id: pages.headRevisionId, content: revisions.content })
      .from(pages)
      .innerJoin(revisions, eq(revisions.id, pages.headRevisionId))
      .where(and(eq(pages.workspaceId, cs.workspaceId), eq(pages.path, path), isNull(pages.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  };
  const result: FileChange[] = [];
  for (const [seq, op] of ops.entries()) {
    if (op.op.startsWith("group.")) {
      const g = await db
        .select({ id: groups.id })
        .from(groups)
        .where(and(eq(groups.workspaceId, cs.workspaceId), eq(groups.slug, (op as { group: string }).group)))
        .limit(1);
      const exists = g.length > 0;
      result.push({ ...groupChange(seq, op), stale: op.op === "group.create" ? exists : !exists });
      continue;
    }
    const o = op as Extract<OpInput, { op: "upsert" | "delete" | "move" }>;
    const live = await liveFor(o.path);
    const liveId = live?.id ?? null;
    const base = { seq, op: o.op, group: null, baseRevisionId: o.base_revision, liveRevisionId: liveId };
    if (o.op === "upsert") {
      result.push({ ...base, kind: live ? "modified" : "added", path: o.path, newPath: null, oldContent: live?.content ?? null, newContent: o.content, stale: o.base_revision !== liveId });
    } else if (o.op === "delete") {
      result.push({ ...base, kind: "deleted", path: o.path, newPath: null, oldContent: live?.content ?? null, newContent: null, stale: !live || o.base_revision !== liveId });
    } else {
      const target = await liveFor(o.new_path);
      result.push({
        ...base,
        kind: "moved",
        path: o.path,
        newPath: o.new_path,
        oldContent: live?.content ?? null,
        newContent: live?.content ?? null,
        stale: !live || o.base_revision !== liveId || !!target,
      });
    }
  }
  return result;
}
