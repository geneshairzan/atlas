/**
 * ATLAS Review (ported from wreview): acceptance criteria R1, R3, R5, R6, R7, R11, members-only privacy,
 * and isolation from document workspaces (own project, members and tokens).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// No request scope in tests: an anonymous caller has no session (cookies() would throw).
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<object>()), getSessionUser: async () => null }));
import { eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, auditEvents, reviewDocuments, reviewProjects, workspaces, type ReviewProject, type User } from "@/db/schema";
import { newApiToken, sha256 } from "@/lib/crypto";
import { addReviewComment, decideReview, loadReview, submitReview } from "@/lib/reviews";
import { addReviewMember, createProjectToken, createReviewProject, removeReviewMember, setReviewMemberRole } from "@/lib/review-projects";
import { GET as listGET, POST as submitPOST } from "@/app/api/v1/review/[project]/items/route";
import { GET as docGET } from "@/app/api/v1/review/[project]/items/[taskId]/route";
import { GET as rfcGET } from "@/app/api/v1/review/[project]/rfcs/[number]/route";
import { closeDb, expectApiError, setup, type Fixture } from "./helpers";

let f: Fixture;
let p: ReviewProject; // the project under test
let other: ReviewProject; // a second project, to prove tokens do not cross projects
let viewer: User;
let raw: string; // project key for p
let otherRaw: string; // project key for `other`
let wsRaw: string; // workspace key (document feature)
let ownerKey: string; // user-level key of f.owner (project owner)
let viewerKey: string; // user-level key of a project viewer
const BASE = "http://localhost:3100";

const userKey = async (u: User) => {
  const t = newApiToken();
  await db.insert(apiTokens).values({ userId: u.id, name: "rv-user", tokenHash: t.hash, prefix: t.prefix, scopes: ["read", "write"], createdBy: u.id });
  return t.raw;
};

beforeAll(async () => {
  process.env.RATE_LIMIT_READ_PER_MIN = "0";
  process.env.RATE_LIMIT_WRITE_PER_MIN = "0";
  f = await setup("reviews");
  const tag = f.ws.slug.replace(/^b-test-reviews-/, "");
  p = await createReviewProject(f.owner, { slug: `rv-test-${tag}`, name: "Review test" });
  other = await createReviewProject(f.owner, { slug: `rv-other-${tag}`, name: "Other" });
  await addReviewMember(p, f.owner, f.reviewer.email, "reviewer");
  viewer = await f.mkUser(null);
  await addReviewMember(p, f.owner, viewer.email, "viewer");
  raw = await createProjectToken(p, f.owner, "agent", ["read", "write"]);
  otherRaw = await createProjectToken(other, f.owner, "agent", ["read", "write"]);
  const t = newApiToken();
  await db.insert(apiTokens).values({ workspaceId: f.ws.id, name: "rv-ws", tokenHash: t.hash, prefix: t.prefix, scopes: ["read", "write"], createdBy: f.owner.id });
  wsRaw = t.raw;
  ownerKey = await userKey(f.owner);
  viewerKey = await userKey(viewer);
});
afterAll(async () => {
  const ids = [p.id, other.id];
  await db.delete(auditEvents).where(or(inArray(auditEvents.entityId, ids), sql`${auditEvents.after}->>'project' in (${p.slug}, ${other.slug})`, sql`${auditEvents.before}->>'project' in (${p.slug}, ${other.slug})`));
  await db.delete(reviewProjects).where(inArray(reviewProjects.id, ids));
  await f.cleanup();
  await closeDb();
});

const headers = (token?: string) => ({ ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json", "x-forwarded-for": "10.0.0.7" });
const post = (body: unknown, token = raw, project = p.slug) =>
  submitPOST(new Request(`${BASE}/api/v1/review/${project}/items`, { method: "POST", headers: headers(token), body: JSON.stringify(body) }), { params: Promise.resolve({ project }) });
const getDoc = (taskId: string, token: string | undefined = raw, project = p.slug) =>
  docGET(new Request(`${BASE}/api/v1/review/${project}/items/${taskId}`, { headers: headers(token) }), { params: Promise.resolve({ project, taskId }) });
const getRfc = (n: string) => rfcGET(new Request(`${BASE}/x`, { headers: headers(raw) }), { params: Promise.resolve({ project: p.slug, number: n }) });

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
    expect((await post({ task_id: "settings", content: "x" })).status).toBe(400);
  });

  it("returns the human review URL under /review/{project}", async () => {
    const j = await (await getDoc("T-1")).json();
    expect(j.url).toBe(`/review/${p.slug}/T-1`);
  });
});

describe("decisions (R5, R6, R7)", () => {
  it("binds approval to a revision; a new revision supersedes it", async () => {
    const v = (await loadReview(p.id, { taskId: "T-1" }))!;
    await expectApiError(decideReview(p, f.reviewer, v.doc.id, "approve", 1, ""), 409, "stale");
    await decideReview(p, f.reviewer, v.doc.id, "approve", 2, "");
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
    const v = (await loadReview(p.id, { taskId: "T-1" }))!;
    await addReviewComment(p, f.reviewer, v.doc.id, "Add a rollback step");
    await expectApiError(decideReview(p, f.reviewer, v.doc.id, "request_changes", 3, " "), 400);
    await decideReview(p, f.reviewer, v.doc.id, "request_changes", 3, "Missing rollback");
    const j = await (await getDoc("T-1")).json();
    expect(j.status).toBe("changes_requested");
    expect(j.decision).toMatchObject({ status: "changes_requested", reason: "Missing rollback", revision: 3 });
    expect(j.comments.filter((c: { resolved: boolean }) => !c.resolved).map((c: { body: string }) => c.body)).toEqual(["Add a rollback step"]);
  });

  it("only reviewers decide; agent-submitted work can be approved by the token owner", async () => {
    const v = (await loadReview(p.id, { taskId: "rfc-auth" }))!;
    await expectApiError(decideReview(p, viewer, v.doc.id, "approve", 1, ""), 403);
    // f.owner created the token that submitted it: still allowed (decision B: the token is the author).
    await decideReview(p, f.owner, v.doc.id, "approve", 1, "");
  });

  it("blocks self-approval of a revision a person submitted through their own session", async () => {
    const r = await submitReview(p, f.ownerActor, { task_id: "T-self", content: "mine" });
    await expectApiError(decideReview(p, f.owner, r.doc.id, "approve", 1, ""), 403, "self_approval");
    await decideReview(p, f.reviewer, r.doc.id, "approve", 1, "");
  });

  it("exposes no decision endpoint to tokens (R6)", async () => {
    const routes = await Promise.all([import("@/app/api/v1/review/[project]/items/route"), import("@/app/api/v1/review/[project]/items/[taskId]/route"), import("@/app/api/v1/review/[project]/rfcs/[number]/route")]);
    const methods = routes.flatMap((m) => Object.keys(m).filter((k) => ["POST", "PUT", "PATCH", "DELETE"].includes(k)));
    expect(methods).toEqual(["POST"]); // submit only
  });

  it("audits submits and decisions", async () => {
    const rows = await db.select({ a: auditEvents.action, ws: auditEvents.workspaceId }).from(auditEvents).where(sql`${auditEvents.after}->>'project' = ${p.slug}`);
    expect(rows.every((r) => r.ws === null)).toBe(true);
    const actions = rows.map((r) => r.a);
    for (const a of ["review.submit", "review.revise", "review.approve", "review.request_changes", "review.comment"]) expect(actions).toContain(a);
  });
});

describe("list", () => {
  it("filters by status, kind and RFC number, with open comment counts", async () => {
    const list = async (q: string) =>
      (await (await listGET(new Request(`${BASE}/x?${q}`, { headers: headers(raw) }), { params: Promise.resolve({ project: p.slug }) })).json()).reviews as { task_id: string; open_comments: number }[];
    const all = await list("");
    expect(all.find((r) => r.task_id === "T-1")?.open_comments).toBe(1);
    expect((await list("kind=rfc")).map((r) => r.task_id).sort()).toEqual(["rfc-auth", "rfc-cache"]);
    expect((await list("status=changes_requested")).map((r) => r.task_id)).toEqual(["T-1"]);
    const rfc = (await loadReview(p.id, { taskId: "rfc-auth" }))!.doc.rfcNo!;
    await post({ task_id: "T-ref", rfc_no: rfc, content: "implements it" });
    expect((await list(`rfc_no=RFC-${rfc}`)).map((r) => r.task_id).sort()).toEqual(["T-ref", "rfc-auth"]);
  });
});

describe("privacy and isolation", () => {
  it("refuses anonymous callers", async () => {
    expect((await getDoc("T-1", "")).status).toBe(401);
  });

  it("refuses workspace keys: review is not part of a workspace", async () => {
    expect((await getDoc("T-1", wsRaw)).status).toBe(403);
    expect((await post({ task_id: "T-ws", content: "x" }, wsRaw)).status).toBe(403);
  });

  it("keeps a project key inside its own project", async () => {
    expect((await getDoc("T-1", otherRaw)).status).toBe(404);
    expect((await post({ task_id: "T-1", content: "# Other" }, otherRaw, other.slug)).status).toBe(201);
    expect((await (await getDoc("T-1", otherRaw, other.slug)).json()).title).toBe("Other");
    expect((await (await getDoc("T-1")).json()).title).toBe("Plan A");
  });

  it("lets user-level keys in by project role; viewers cannot submit", async () => {
    expect((await getDoc("T-1", ownerKey)).status).toBe(200);
    expect((await getDoc("T-1", viewerKey)).status).toBe(200);
    expect((await post({ task_id: "T-viewer", content: "x" }, viewerKey)).status).toBe(403);
    const outsider = await userKey(await f.mkUser("owner")); // workspace owner, not a project member
    expect((await getDoc("T-1", outsider)).status).toBe(404);
  });

  it("accepts a member's user-level key as HTTP Basic (MCP OAuth client)", async () => {
    const [k] = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, sha256(ownerKey)));
    const basic = (secret: string) => docGET(new Request(`${BASE}/x`, { headers: { authorization: `Basic ${Buffer.from(`${k.id}:${secret}`).toString("base64")}` } }), { params: Promise.resolve({ project: p.slug, taskId: "T-1" }) });
    expect((await basic(ownerKey)).status).toBe(200);
    expect((await basic("wrong")).status).toBe(401);
  });

  it("keeps at least one owner", async () => {
    await expectApiError(setReviewMemberRole(p, f.owner, f.owner.id, "reviewer"), 400);
    await expectApiError(removeReviewMember(p, f.owner, f.owner.id), 400);
  });

  it("survives deleting a document workspace", async () => {
    const before = await db.select({ id: reviewDocuments.id }).from(reviewDocuments).where(eq(reviewDocuments.projectId, p.id));
    await db.delete(workspaces).where(eq(workspaces.id, f.ws.id));
    const after = await db.select({ id: reviewDocuments.id }).from(reviewDocuments).where(eq(reviewDocuments.projectId, p.id));
    expect(after.length).toBe(before.length);
    expect(after.length).toBeGreaterThan(0);
  });
});
