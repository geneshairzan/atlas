/** Workspace restore and purge (src/lib/workspace-lifecycle.ts) and the maintenance job. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { stat } from "node:fs/promises";
import { db } from "@/db";
import { attachments, auditEvents, members, pages, workspaces, type Workspace } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { submitChangeset } from "@/lib/changesets";
import { saveAttachment } from "@/lib/attachments";
import { blobPath } from "@/lib/storage";
import { listDeletedWorkspaces, purgeWorkspace, restoreWorkspace, WorkspaceLifecycleError } from "@/lib/workspace-lifecycle";
import { purgeExpiredWorkspaces } from "@/lib/maintenance";
import type { Actor } from "@/lib/audit";

const suffix = randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, "x");
let userId: string;
const created: string[] = [];
const sys: Actor = { type: "system", label: "system:test" };

async function insertUser(): Promise<string> {
  const cols = (await db.execute<{ column_name: string }>(sql`select column_name from information_schema.columns where table_name = 'users'`)).map((r) => r.column_name);
  const values: Record<string, string> = { email: `h-life-${suffix}@example.test`, name: "H life" };
  if (cols.includes("password_hash")) values.password_hash = "x";
  if (cols.includes("sentra_id")) values.sentra_id = `usr_h_life_${suffix}`;
  const names = Object.keys(values);
  const rows = await db.execute<{ id: string }>(
    sql`insert into users (${sql.raw(names.join(", "))}) values (${sql.join(names.map((n) => sql`${values[n]}`), sql`, `)}) returning id`,
  );
  return rows[0].id;
}

async function mkWorkspace(tag: string, deletedDaysAgo: number | null): Promise<Workspace> {
  const [ws] = await db
    .insert(workspaces)
    .values({
      name: `H ${tag}`,
      slug: `h-life-${tag}-${suffix}`,
      requireReview: false,
      createdBy: userId,
      deletedAt: deletedDaysAgo === null ? null : new Date(Date.now() - deletedDaysAgo * 864e5),
    })
    .returning();
  created.push(ws.id);
  await db.insert(members).values({ workspaceId: ws.id, userId, role: "owner" });
  return ws;
}

beforeAll(async () => {
  userId = await insertUser();
});

afterAll(async () => {
  for (const id of created) {
    await db.delete(pages).where(eq(pages.workspaceId, id));
    await db.delete(workspaces).where(eq(workspaces.id, id));
    await db.delete(auditEvents).where(eq(auditEvents.workspaceId, id));
    await db.delete(auditEvents).where(and(eq(auditEvents.entityId, id), eq(auditEvents.action, "workspace.purge")));
  }
  await db.execute(sql`delete from users where id = ${userId}`);
});

describe("restoreWorkspace", () => {
  it("restores within the window and audits", async () => {
    const ws = await mkWorkspace("restore", 3);
    await db.insert(pages).values({ workspaceId: ws.id, slug: "p", path: "p", title: "P" });
    const listed = (await listDeletedWorkspaces()).find((d) => d.id === ws.id);
    expect(listed?.restorable).toBe(true);
    expect([listed?.members, listed?.pages]).toEqual([1, 1]);
    const r = await restoreWorkspace(ws.id, sys);
    expect(r.deletedAt).toBeNull();
    const [ev] = await db.select().from(auditEvents).where(and(eq(auditEvents.workspaceId, ws.id), eq(auditEvents.action, "workspace.restore")));
    expect(ev).toBeTruthy();
  });

  it("refuses after 30 days and for live workspaces", async () => {
    const old = await mkWorkspace("expired", 31);
    await expect(restoreWorkspace(old.id, sys)).rejects.toMatchObject({ code: "expired" });
    expect((await listDeletedWorkspaces()).find((d) => d.id === old.id)?.restorable).toBe(false);
    const live = await mkWorkspace("live", null);
    await expect(restoreWorkspace(live.id, sys)).rejects.toBeInstanceOf(WorkspaceLifecycleError);
  });
});

describe("purgeWorkspace", () => {
  it("hard deletes rows and unshared files, keeps a platform audit event", async () => {
    const ws = await mkWorkspace("purge", null);
    const actor: Actor = { type: "user", id: userId, label: "h" };
    await submitChangeset(ws, actor, { message: "g", ops: [{ op: "group.create", group: "docs", name: "Docs" }] });
    const bytes = Buffer.from(`h-life unique ${suffix} ${randomToken(8)}\n`);
    const { attachment } = await saveAttachment(ws, actor, { name: "note.txt", bytes });
    await submitChangeset(ws, actor, { message: "p", ops: [{ op: "upsert", path: "docs/a", content: `# A\n\n[n](att:${attachment.id})`, base_revision: null }] });
    const file = blobPath(attachment.blobKey);
    await stat(file); // exists

    await expect(purgeWorkspace(ws.id, sys)).rejects.toMatchObject({ code: "not_deleted" });
    await db.update(workspaces).set({ deletedAt: new Date() }).where(eq(workspaces.id, ws.id));
    const r = await purgeWorkspace(ws.id, sys);
    expect(r).toMatchObject({ slug: ws.slug, attachments: 1, blobsDeleted: 1 });
    expect(await db.select().from(workspaces).where(eq(workspaces.id, ws.id))).toEqual([]);
    expect(await db.select().from(attachments).where(eq(attachments.workspaceId, ws.id))).toEqual([]);
    await expect(stat(file)).rejects.toThrow();
    const [ev] = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, ws.id), eq(auditEvents.action, "workspace.purge")));
    expect(ev.workspaceId).toBeNull();
    expect((ev.before as { slug: string }).slug).toBe(ws.slug);
  });

  it("keeps blobs another workspace still uses", async () => {
    const a = await mkWorkspace("share-a", null);
    const b = await mkWorkspace("share-b", null);
    const actor: Actor = { type: "user", id: userId, label: "h" };
    const bytes = Buffer.from(`h-life shared ${suffix}\n`);
    const { attachment: att } = await saveAttachment(a, actor, { name: "s.txt", bytes });
    await saveAttachment(b, actor, { name: "s.txt", bytes });
    await db.update(workspaces).set({ deletedAt: new Date() }).where(eq(workspaces.id, a.id));
    const r = await purgeWorkspace(a.id, sys);
    expect(r.blobsDeleted).toBe(0);
    await stat(blobPath(att.blobKey));
  });
});

describe("maintenance: purgeExpiredWorkspaces", () => {
  it("dry run lists, real run purges only workspaces past 30 days", async () => {
    const old = await mkWorkspace("maint-old", 40);
    const recent = await mkWorkspace("maint-new", 5);
    const dry = await purgeExpiredWorkspaces({ dryRun: true });
    expect(dry.lines.some((l) => l.includes(old.slug))).toBe(true);
    expect(dry.lines.some((l) => l.includes(recent.slug))).toBe(false);
    expect((await db.select().from(workspaces).where(eq(workspaces.id, old.id))).length).toBe(1);
    await purgeExpiredWorkspaces();
    expect((await db.select().from(workspaces).where(eq(workspaces.id, old.id))).length).toBe(0);
    expect((await db.select().from(workspaces).where(eq(workspaces.id, recent.id))).length).toBe(1);
  });
});
