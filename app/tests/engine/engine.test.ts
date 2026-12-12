import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments, auditEvents, changesets, groups, pages, revisions, workspaces } from "@/db/schema";
import { approveChangeset, previewChangeset, rejectChangeset, requestChanges, submitChangeset } from "@/lib/changesets";
import { closeDb, expectApiError, setup, type Fixture } from "./helpers";

let f: Fixture;
beforeAll(async () => {
  f = await setup("engine");
});
afterAll(async () => {
  await f.cleanup();
  await closeDb();
});

const setReview = async (on: boolean, allowSelf = false) => {
  await db.update(workspaces).set({ requireReview: on, allowSelfApproval: allowSelf }).where(eq(workspaces.id, f.ws.id));
  f.ws = await f.refresh();
};
const live = async (path: string) =>
  (await db.select().from(pages).where(and(eq(pages.workspaceId, f.ws.id), eq(pages.path, path))).limit(5)).find((p) => !p.deletedAt) ?? null;

describe("apply without review", () => {
  it("creates, updates, derives titles and audits", async () => {
    const r = await submitChangeset(f.ws, f.tokenActor, {
      message: "create",
      ops: [{ op: "upsert", path: "alpha", content: "---\ntitle: Alpha Page\n---\nbody", base_revision: null }],
    });
    expect(r.changeset.status).toBe("applied");
    expect(r.revisions).toHaveLength(1);
    const p = await live("alpha");
    expect(p?.title).toBe("Alpha Page");
    expect(p?.headRevisionId).toBe(r.revisions[0].revision_id);

    const r2 = await submitChangeset(f.ws, f.tokenActor, {
      message: "update",
      ops: [{ op: "upsert", path: "alpha", content: "# Heading Title\ntext", base_revision: r.revisions[0].revision_id }],
    });
    expect(r2.revisions[0].number).toBe(2);
    expect((await live("alpha"))?.title).toBe("Heading Title");

    const events = await db.select().from(auditEvents).where(eq(auditEvents.changesetId, r2.changeset.id));
    expect(events.map((e) => e.action).sort()).toEqual(["changeset.apply", "changeset.create", "page.update"]);
  });

  it("returns 409 with details on base mismatch and writes nothing", async () => {
    const before = await live("alpha");
    const err = await expectApiError(
      submitChangeset(f.ws, f.tokenActor, {
        message: "stale",
        ops: [
          { op: "upsert", path: "beta", content: "new", base_revision: null },
          { op: "upsert", path: "alpha", content: "x", base_revision: "00000000-0000-4000-8000-000000000000" },
        ],
      }),
      409,
      "conflict",
    );
    expect((err.details as { path: string }[])[0].path).toBe("alpha");
    expect(await live("beta")).toBeNull(); // atomic
    expect((await live("alpha"))?.headRevisionId).toBe(before?.headRevisionId);
  });

  it("rejects create when the page exists", async () => {
    await expectApiError(
      submitChangeset(f.ws, f.tokenActor, { message: "dup", ops: [{ op: "upsert", path: "alpha", content: "x", base_revision: null }] }),
      409,
    );
  });

  it("validates paths and frontmatter (400)", async () => {
    await expectApiError(submitChangeset(f.ws, f.tokenActor, { message: "bad", ops: [{ op: "upsert", path: "A/B/C", content: "x", base_revision: null }] }), 400);
    await expectApiError(
      submitChangeset(f.ws, f.tokenActor, { message: "bad", ops: [{ op: "upsert", path: "fm", content: "---\n: [\n---\n", base_revision: null }] }),
      400,
    );
    await expectApiError(submitChangeset(f.ws, f.tokenActor, { message: "", ops: [] }), 400);
    await expectApiError(
      submitChangeset(f.ws, f.tokenActor, { message: "no group", ops: [{ op: "upsert", path: "nogroup/page", content: "x", base_revision: null }] }),
      400,
      "group_not_found",
    );
  });
});

describe("groups, move, delete", () => {
  it("creates group and page in one changeset, moves and deletes keeping history", async () => {
    const r = await submitChangeset(f.ws, f.tokenActor, {
      message: "group",
      ops: [
        { op: "group.create", group: "notes", name: "Notes" },
        { op: "upsert", path: "notes/one", content: "one", base_revision: null },
        { op: "upsert", path: "notes/index", content: "landing", base_revision: null },
      ],
    });
    const one = await live("notes/one");
    expect(one?.groupId).toBeTruthy();
    expect((await live("notes/index"))?.title).toBe("Notes");

    const mv = await submitChangeset(f.ws, f.tokenActor, {
      message: "move",
      ops: [{ op: "move", path: "notes/one", new_path: "moved", base_revision: r.revisions[0].revision_id }],
    });
    const moved = await live("moved");
    expect(moved?.id).toBe(one?.id); // same page id
    expect(moved?.groupId).toBeNull();
    expect(mv.revisions[0].number).toBe(2);

    await submitChangeset(f.ws, f.tokenActor, { message: "del", ops: [{ op: "delete", path: "moved", base_revision: mv.revisions[0].revision_id }] });
    expect(await live("moved")).toBeNull();
    const hist = await db.select().from(revisions).where(eq(revisions.pageId, one!.id));
    expect(hist).toHaveLength(3);
    expect(hist.find((h) => h.number === 3)?.deleted).toBe(true);
  });

  it("refuses to delete a non-empty group, allows it after the page is deleted in the same changeset", async () => {
    const idx = await live("notes/index");
    await expectApiError(submitChangeset(f.ws, f.tokenActor, { message: "gd", ops: [{ op: "group.delete", group: "notes" }] }), 409);
    await submitChangeset(f.ws, f.tokenActor, {
      message: "gd2",
      ops: [
        { op: "delete", path: "notes/index", base_revision: idx!.headRevisionId! },
        { op: "group.delete", group: "notes" },
      ],
    });
    expect(await db.select().from(groups).where(and(eq(groups.workspaceId, f.ws.id), eq(groups.slug, "notes")))).toHaveLength(0);
  });

  it("renames a group and repaths its live pages", async () => {
    await submitChangeset(f.ws, f.tokenActor, {
      message: "g",
      ops: [
        { op: "group.create", group: "old", name: "Old" },
        { op: "upsert", path: "old/p", content: "p", base_revision: null },
      ],
    });
    await submitChangeset(f.ws, f.tokenActor, { message: "rn", ops: [{ op: "group.rename", group: "old", new_group: "fresh", name: "Fresh" }] });
    expect(await live("fresh/p")).not.toBeNull();
    expect(await live("old/p")).toBeNull();
  });
});

describe("nested folders", () => {
  it("creates nested pages, titles untitled folder landings, and keeps paths on group rename", async () => {
    await submitChangeset(f.ws, f.tokenActor, {
      message: "nest",
      ops: [
        { op: "group.create", group: "tech", name: "Tech" },
        { op: "upsert", path: "tech/ai-skill/index", content: "no heading", base_revision: null },
        { op: "upsert", path: "tech/ai-skill/sub/deep", content: "# Deep", base_revision: null },
      ],
    });
    expect((await live("tech/ai-skill/index"))?.title).toBe("Ai skill");
    await submitChangeset(f.ws, f.tokenActor, { message: "rn", ops: [{ op: "group.rename", group: "tech", new_group: "technology" }] });
    expect(await live("technology/ai-skill/sub/deep")).not.toBeNull();
    expect(await live("technology/ai-skill/index")).not.toBeNull();
  });
  it("rejects a page where a folder exists and a folder where a page exists (409)", async () => {
    await expectApiError(
      submitChangeset(f.ws, f.tokenActor, { message: "c1", ops: [{ op: "upsert", path: "technology/ai-skill", content: "x", base_revision: null }] }),
      409,
    );
    const r = await submitChangeset(f.ws, f.tokenActor, { message: "c2", ops: [{ op: "upsert", path: "technology/leaf", content: "x", base_revision: null }] });
    await expectApiError(
      submitChangeset(f.ws, f.tokenActor, { message: "c3", ops: [{ op: "upsert", path: "technology/leaf/child", content: "x", base_revision: null }] }),
      409,
    );
    // A page can become its own folder's landing.
    await submitChangeset(f.ws, f.tokenActor, {
      message: "c4",
      ops: [{ op: "move", path: "technology/leaf", new_path: "technology/leaf/index", base_revision: r.revisions[0].revision_id }],
    });
    expect(await live("technology/leaf/index")).not.toBeNull();
  });
  it("rejects paths deeper than five segments (400)", async () => {
    await expectApiError(
      submitChangeset(f.ws, f.tokenActor, { message: "deep", ops: [{ op: "upsert", path: "technology/a/b/c/d/e", content: "x", base_revision: null }] }),
      400,
    );
  });
});

describe("idempotency and token restrictions", () => {
  it("returns the same changeset for a repeated Idempotency-Key", async () => {
    const input = { message: "idem", ops: [{ op: "upsert" as const, path: "idem", content: "x", base_revision: null }], idempotencyKey: "key-1" };
    const a = await submitChangeset(f.ws, f.tokenActor, input);
    const b = await submitChangeset(f.ws, f.tokenActor, input);
    expect(b.replayed).toBe(true);
    expect(b.changeset.id).toBe(a.changeset.id);
    expect(b.revisions).toHaveLength(1);
  });

  it("enforces token group scope and write scope", async () => {
    const { actor } = await f.mkToken({ groupScope: ["allowed"] });
    await expectApiError(
      submitChangeset(f.ws, actor, { message: "root", ops: [{ op: "upsert", path: "rootpage", content: "x", base_revision: null }] }),
      403,
      "group_forbidden",
    );
    const { actor: ro } = await f.mkToken({ scopes: ["read"] });
    await expectApiError(submitChangeset(f.ws, ro, { message: "ro", ops: [{ op: "upsert", path: "ro", content: "x", base_revision: null }] }), 403);
  });

  it("lets admins write directly and blocks viewers", async () => {
    const r = await submitChangeset(f.ws, f.ownerActor, { message: "admin", ops: [{ op: "upsert", path: "by-owner", content: "x", base_revision: null }] });
    expect(r.changeset.status).toBe("applied");
    const viewer = await f.mkUser("viewer");
    await expectApiError(
      submitChangeset(f.ws, { type: "user", id: viewer.id, label: viewer.email }, { message: "v", ops: [{ op: "upsert", path: "v", content: "x", base_revision: null }] }),
      403,
    );
  });
});

describe("review", () => {
  it("stores pending without live changes, then approve applies atomically", async () => {
    await setReview(true);
    const r = await submitChangeset(f.ws, f.tokenActor, {
      message: "pending",
      ops: [
        { op: "upsert", path: "rev-a", content: "a", base_revision: null },
        { op: "upsert", path: "rev-b", content: "b", base_revision: null },
      ],
    });
    expect(r.changeset.status).toBe("pending");
    expect(r.revisions).toHaveLength(0);
    expect(await live("rev-a")).toBeNull();

    const preview = await previewChangeset(r.changeset.id);
    expect(preview.map((p) => p.kind)).toEqual(["added", "added"]);
    expect(preview.every((p) => !p.stale)).toBe(true);

    const done = await approveChangeset(f.ws, f.reviewer, r.changeset.id);
    expect(done.status).toBe("applied");
    expect(await live("rev-a")).not.toBeNull();
    expect(await live("rev-b")).not.toBeNull();
    const applied = await previewChangeset(r.changeset.id);
    expect(applied[0].newContent).toBe("a");
  });

  it("rejects pending submissions that already conflict (409)", async () => {
    await expectApiError(
      submitChangeset(f.ws, f.tokenActor, { message: "c", ops: [{ op: "upsert", path: "rev-a", content: "x", base_revision: null }] }),
      409,
    );
  });

  it("flags stale on preview and refuses approval with 409 stale", async () => {
    const a = await live("rev-a");
    const p = await submitChangeset(f.ws, f.tokenActor, { message: "edit", ops: [{ op: "upsert", path: "rev-a", content: "edit 1", base_revision: a!.headRevisionId }] });
    // admin changes the page directly meanwhile
    await submitChangeset(f.ws, f.ownerActor, { message: "direct", ops: [{ op: "upsert", path: "rev-a", content: "direct", base_revision: a!.headRevisionId }] });
    const preview = await previewChangeset(p.changeset.id);
    expect(preview[0].stale).toBe(true);
    await expectApiError(approveChangeset(f.ws, f.reviewer, p.changeset.id), 409, "stale");
    const [cs] = await db.select().from(changesets).where(eq(changesets.id, p.changeset.id));
    expect(cs.status).toBe("pending");
  });

  it("rejects and requests changes with a note", async () => {
    const p1 = await submitChangeset(f.ws, f.tokenActor, { message: "r1", ops: [{ op: "upsert", path: "rej", content: "x", base_revision: null }] });
    await expectApiError(rejectChangeset(f.ws, f.reviewer, p1.changeset.id, " "), 400);
    const rej = await rejectChangeset(f.ws, f.reviewer, p1.changeset.id, "off topic");
    expect(rej.status).toBe("rejected");
    expect(rej.decisionNote).toBe("off topic");
    await expectApiError(approveChangeset(f.ws, f.reviewer, p1.changeset.id), 409, "invalid_state");

    const p2 = await submitChangeset(f.ws, f.tokenActor, { message: "r2", ops: [{ op: "upsert", path: "rc", content: "x", base_revision: null }] });
    const rc = await requestChanges(f.ws, f.reviewer, p2.changeset.id, "add sources");
    expect(rc.status).toBe("changes_requested");
  });

  it("blocks self-approval unless allowed, and requires reviewer role", async () => {
    const { actor } = await f.mkToken({ createdBy: f.reviewer.id });
    const p = await submitChangeset(f.ws, actor, { message: "self", ops: [{ op: "upsert", path: "self", content: "x", base_revision: null }] });
    await expectApiError(approveChangeset(f.ws, f.reviewer, p.changeset.id), 403, "self_approval");
    const viewer = await f.mkUser("viewer");
    await expectApiError(approveChangeset(f.ws, viewer, p.changeset.id), 403, "forbidden");
    await setReview(true, true);
    const ok = await approveChangeset(f.ws, f.reviewer, p.changeset.id);
    expect(ok.status).toBe("applied");
  });

  it("marks attachments linked on apply", async () => {
    await setReview(false);
    const [a] = await db
      .insert(attachments)
      .values({ workspaceId: f.ws.id, sha256: "f".repeat(64), filename: "x.png", mime: "image/png", size: 1, blobKey: "ff/ff/x", uploadedByType: "token", uploadedById: f.token.id })
      .returning();
    await submitChangeset(f.ws, f.tokenActor, { message: "att", ops: [{ op: "upsert", path: "with-att", content: `![x](att:${a.id})`, base_revision: null }] });
    const [after] = await db.select().from(attachments).where(eq(attachments.id, a.id));
    expect(after.firstLinkedAt).not.toBeNull();
  });
});
