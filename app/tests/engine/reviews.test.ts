/**
 * RFC review (ported from wreview): acceptance criteria R1, R3, R5, R6, R7, R11, plus members-only privacy.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// No request scope in tests: an anonymous caller has no session (cookies() would throw).
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<object>()), getSessionUser: async () => null }));
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, auditEvents, workspaces } from "@/db/schema";
import { newApiToken } from "@/lib/crypto";
import { addReviewComment, decideReview, loadReview, submitReview } from "@/lib/reviews";
import { GET as listGET, POST as submitPOST } from "@/app/api/v1/w/[slug]/reviews/route";
import { GET as docGET } from "@/app/api/v1/w/[slug]/reviews/[taskId]/route";
import { GET as rfcGET } from "@/app/api/v1/w/[slug]/rfcs/[number]/route";
import { closeDb, expectApiError, setup, type Fixture } from "./helpers";

let f: Fixture;
let raw: string;
let scopedRaw: string;
const BASE = "http://localhost:3100";

beforeAll(async () => {
  process.env.RATE_LIMIT_READ_PER_MIN = "0";
  process.env.RATE_LIMIT_WRITE_PER_MIN = "0";
  f = await setup("reviews");
  for (const scope of [null, ["docs"]]) {
    const t = newApiToken();
    await db.insert(apiTokens).values({ workspaceId: f.ws.id, name: `rv-${scope ? "scoped" : "all"}`, tokenHash: t.hash, prefix: t.prefix, scopes: ["read", "write"], groupScope: scope, createdBy: f.owner.id });
    if (scope) scopedRaw = t.raw;
    else raw = t.raw;
  }
});
afterAll(async () => {
  await f.cleanup();
  await closeDb();
});

const headers = (token?: string) => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", "x-forwarded-for": "10.0.0.7" });
const post = (body: unknown, token = raw) =>
  submitPOST(new Request(`${BASE}/api/v1/w/${f.ws.slug}/reviews`, { method: "POST", headers: headers(token), body: JSON.stringify(body) }), { params: Promise.resolve({ slug: f.ws.slug }) });
const getDoc = (taskId: string, token: string | undefined = raw) =>
  docGET(new Request(`${BASE}/api/v1/w/${f.ws.slug}/reviews/${taskId}`, { headers: headers(token) }), { params: Promise.resolve({ slug: f.ws.slug, taskId }) });
const getRfc = (n: string) => rfcGET(new Request(`${BASE}/x`, { headers: headers(raw) }), { params: Promise.resolve({ slug: f.ws.slug, number: n }) });

describe("submit (R1, R3)", () => {
  it("creates revision 1, then revision 2 for the same task_id; identical content is a no-op (R11)", async () => {
    const a = await post({ task_id: "T-1", content: "# Plan A\nv1" });
    expect(a.status).toBe(201);
    const b = await post({ task_id: "T-1", content: "# Plan A\nv2" });
    const bj = await b.json();
    expect(b.status).toBe(200);
    expect(bj.current_revision).toBe(2);
    expect(bj.revision_created).toBe(true);
    const c = await (await post({ task_id: "T-1", content: "# Plan A\nv2" })).json();
    expect(c.revision_created).toBe(false);
    expect(c.current_revision).toBe(2);
    expect(c.title).toBe("Plan A");
  });

  it("allocates distinct RFC numbers and looks them up by number", async () => {
    const r1 = await (await post({ task_id: "rfc-auth", kind: "rfc", content: "# Auth" })).json();
    const r2 = await (await post({ task_id: "rfc-cache", kind: "rfc", content: "# Cache" })).json();
    expect(r2.rfc_no).toBe(r1.rfc_no + 1);
    const got = await (await getRfc(`RFC-${String(r2.rfc_no).padStart(4, "0")}`)).json();
    expect(got.task_id).toBe("rfc-cache");
    expect(got.content).toBe("# Cache");
  });

  it("rejects a client-chosen rfc_no for an rfc and a kind change", async () => {
    expect((await post({ task_id: "rfc-x", kind: "rfc", rfc_no: 99, content: "x" })).status).toBe(400);
    expect((await post({ task_id: "rfc-auth", kind: "task", content: "x" })).status).toBe(400);
  });
});

describe("decisions (R5, R6, R7)", () => {
  it("binds approval to a revision; a new revision supersedes it", async () => {
    const v = (await loadReview(f.ws.id, { taskId: "T-1" }))!;
    await expectApiError(decideReview(f.ws, f.reviewer, v.doc.id, "approve", 1, ""), 409, "stale");
    await decideReview(f.ws, f.reviewer, v.doc.id, "approve", 2, "");
    let j = await (await getDoc("T-1")).json();
    expect(j.status).toBe("approved");
    expect(j.approved_is_current).toBe(true);

    await post({ task_id: "T-1", content: "# Plan A\nv3" });
    j = await (await getDoc("T-1")).json();
    expect(j.status).toBe("submitted");
    expect(j.approved_revision).toBe(2);
    expect(j.current_revision).toBe(3);
    expect(j.approved_is_current).toBe(false);
  });

  it("returns the reason and unresolved comments after changes_requested", async () => {
    const v = (await loadReview(f.ws.id, { taskId: "T-1" }))!;
    await addReviewComment(f.ws, f.reviewer, v.doc.id, "Add a rollback step");
    await expectApiError(decideReview(f.ws, f.reviewer, v.doc.id, "request_changes", 3, " "), 400);
    await decideReview(f.ws, f.reviewer, v.doc.id, "request_changes", 3, "Missing rollback");
    const j = await (await getDoc("T-1")).json();
    expect(j.status).toBe("changes_requested");
    expect(j.decision).toMatchObject({ status: "changes_requested", reason: "Missing rollback", revision: 3 });
    expect(j.comments.filter((c: { resolved: boolean }) => !c.resolved).map((c: { body: string }) => c.body)).toEqual(["Add a rollback step"]);
  });

  it("only reviewers decide; agent-submitted work can be approved by the token owner", async () => {
    const viewer = await f.mkUser("viewer");
    const v = (await loadReview(f.ws.id, { taskId: "rfc-auth" }))!;
    await expectApiError(decideReview(f.ws, viewer, v.doc.id, "approve", 1, ""), 403);
    // f.owner created the token that submitted it: still allowed (decision B: the token is the author).
    await decideReview(f.ws, f.owner, v.doc.id, "approve", 1, "");
  });

  it("blocks self-approval of a revision a person submitted through their own session", async () => {
    const r = await submitReview(f.ws, f.ownerActor, { task_id: "T-self", content: "mine" });
    await expectApiError(decideReview(f.ws, f.owner, r.doc.id, "approve", 1, ""), 403, "self_approval");
    await decideReview(f.ws, f.reviewer, r.doc.id, "approve", 1, "");
  });

  it("exposes no decision endpoint to tokens (R6)", async () => {
    const routes = await Promise.all([import("@/app/api/v1/w/[slug]/reviews/route"), import("@/app/api/v1/w/[slug]/reviews/[taskId]/route"), import("@/app/api/v1/w/[slug]/rfcs/[number]/route")]);
    const methods = routes.flatMap((m) => Object.keys(m).filter((k) => ["POST", "PUT", "PATCH", "DELETE"].includes(k)));
    expect(methods).toEqual(["POST"]); // submit only
  });

  it("audits submits and decisions", async () => {
    const actions = (await db.select({ a: auditEvents.action }).from(auditEvents).where(eq(auditEvents.workspaceId, f.ws.id))).map((r) => r.a);
    for (const a of ["review.submit", "review.revise", "review.approve", "review.request_changes", "review.comment"]) expect(actions).toContain(a);
  });
});

describe("list", () => {
  it("filters by status, kind and RFC number, with open comment counts", async () => {
    const list = async (q: string) =>
      (await (await listGET(new Request(`${BASE}/x?${q}`, { headers: headers(raw) }), { params: Promise.resolve({ slug: f.ws.slug }) })).json()).reviews as { task_id: string; open_comments: number }[];
    const all = await list("");
    expect(all.find((r) => r.task_id === "T-1")?.open_comments).toBe(1);
    expect((await list("kind=rfc")).map((r) => r.task_id).sort()).toEqual(["rfc-auth", "rfc-cache"]);
    expect((await list("status=changes_requested")).map((r) => r.task_id)).toEqual(["T-1"]);
    const rfc = (await loadReview(f.ws.id, { taskId: "rfc-auth" }))!.doc.rfcNo!;
    await post({ task_id: "T-ref", rfc_no: rfc, content: "implements it" });
    expect((await list(`rfc_no=RFC-${rfc}`)).map((r) => r.task_id).sort()).toEqual(["T-ref", "rfc-auth"]);
  });
});

describe("privacy", () => {
  it("hides reviews from anonymous callers even in a public workspace", async () => {
    await db.update(workspaces).set({ visibility: "public" }).where(eq(workspaces.id, f.ws.id));
    try {
      expect((await getDoc("T-1", "")).status).toBe(404);
    } finally {
      await db.update(workspaces).set({ visibility: "private" }).where(eq(workspaces.id, f.ws.id));
    }
  });

  it("refuses group-scoped tokens", async () => {
    expect((await getDoc("T-1", scopedRaw)).status).toBe(403);
    const l = await listGET(new Request(`${BASE}/x`, { headers: headers(scopedRaw) }), { params: Promise.resolve({ slug: f.ws.slug }) });
    expect(l.status).toBe(403);
  });
});
