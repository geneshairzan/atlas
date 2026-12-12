/**
 * API reads honour a token's group restriction; API calls are rate limited.
 * Calls the route handlers directly with Bearer tokens (no HTTP server needed).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, auditEvents, members, pages, workspaces, type Workspace } from "@/db/schema";
import { newApiToken, randomToken } from "@/lib/crypto";
import { submitChangeset } from "@/lib/changesets";
import { resetApiLimiters } from "@/lib/ratelimit";
import { GET as infoGET } from "@/app/api/v1/w/[slug]/route";
import { GET as treeGET } from "@/app/api/v1/w/[slug]/tree/route";
import { GET as searchGET } from "@/app/api/v1/w/[slug]/search/route";
import { GET as pageGET } from "@/app/api/v1/w/[slug]/pages/[...path]/route";
import { GET as changesetsGET } from "@/app/api/v1/w/[slug]/changesets/route";
import { GET as changesetGET } from "@/app/api/v1/w/[slug]/changesets/[number]/route";

const suffix = randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, "x");
let ws: Workspace;
let userId: string;
const raw: Record<string, string> = {};
const BASE = "http://localhost:3100";

/** Insert a user whatever the current users columns are (schema is mid-migration). */
async function insertUser(): Promise<string> {
  const cols = (await db.execute<{ column_name: string }>(sql`select column_name from information_schema.columns where table_name = 'users'`)).map((r) => r.column_name);
  const values: Record<string, string> = { email: `h-test-${suffix}@example.test`, name: "H test" };
  if (cols.includes("password_hash")) values.password_hash = "x";
  if (cols.includes("sentra_id")) values.sentra_id = `usr_h_test_${suffix}`;
  const names = Object.keys(values);
  const rows = await db.execute<{ id: string }>(
    sql`insert into users (${sql.raw(names.join(", "))}) values (${sql.join(names.map((n) => sql`${values[n]}`), sql`, `)}) returning id`,
  );
  return rows[0].id;
}

async function mkToken(name: string, groupScope: string[] | null) {
  const t = newApiToken();
  await db.insert(apiTokens).values({ workspaceId: ws.id, name, tokenHash: t.hash, prefix: t.prefix, scopes: ["read", "write"], groupScope, createdBy: userId });
  raw[name] = t.raw;
  const [tok] = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, t.hash));
  return tok;
}

const req = (token: string, url: string) => new Request(`${BASE}${url}`, { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": "10.0.0.9" } });
const p = <T extends object>(v: T) => ({ params: Promise.resolve(v) });

beforeAll(async () => {
  process.env.RATE_LIMIT_READ_PER_MIN = "0";
  process.env.RATE_LIMIT_WRITE_PER_MIN = "0";
  resetApiLimiters();
  userId = await insertUser();
  [ws] = await db.insert(workspaces).values({ name: "H scope", slug: `h-test-scope-${suffix}`, requireReview: false, createdBy: userId }).returning();
  await db.insert(members).values({ workspaceId: ws.id, userId, role: "owner" });
  const admin = await mkToken("all", null);
  const actor = { type: "token" as const, id: admin.id, label: "token:all" };
  const write = (message: string, ops: Parameters<typeof submitChangeset>[2]["ops"]) => submitChangeset(ws, actor, { message, ops });
  await write("groups", [
    { op: "group.create", group: "alpha", name: "Alpha" },
    { op: "group.create", group: "beta", name: "Beta" },
  ]);
  await write("alpha page", [{ op: "upsert", path: "alpha/one", content: "# One\n\nzebrafish alpha", base_revision: null }]); // #2
  await write("beta page", [{ op: "upsert", path: "beta/two", content: "# Two\n\nzebrafish beta", base_revision: null }]); // #3
  await write("root page", [
    { op: "upsert", path: "index", content: "# Home\n\nzebrafish root", base_revision: null },
    { op: "upsert", path: "schema", content: "# Schema", base_revision: null },
  ]); // #4
  await mkToken("alpha-only", ["alpha"]);
  await mkToken("root-alpha", ["", "alpha"]);
});

afterAll(async () => {
  await db.delete(pages).where(eq(pages.workspaceId, ws.id));
  await db.delete(workspaces).where(eq(workspaces.id, ws.id));
  await db.delete(auditEvents).where(eq(auditEvents.workspaceId, ws.id));
  await db.execute(sql`delete from users where id = ${userId}`);
  delete process.env.RATE_LIMIT_READ_PER_MIN;
  delete process.env.RATE_LIMIT_WRITE_PER_MIN;
  resetApiLimiters();
});

afterEach(() => resetApiLimiters());

describe("token group restriction on reads", () => {
  it("tree hides other groups and root", async () => {
    const all = await (await treeGET(req(raw.all, `/api/v1/w/${ws.slug}/tree`), p({ slug: ws.slug }))).json();
    expect(all.groups.map((g: { slug: string }) => g.slug).sort()).toEqual(["alpha", "beta"]);
    expect(all.root.pages.length).toBe(2);

    const a = await (await treeGET(req(raw["alpha-only"], `/api/v1/w/${ws.slug}/tree`), p({ slug: ws.slug }))).json();
    expect(a.groups.map((g: { slug: string }) => g.slug)).toEqual(["alpha"]);
    expect(a.root.pages).toEqual([]);

    const ra = await (await treeGET(req(raw["root-alpha"], `/api/v1/w/${ws.slug}/tree`), p({ slug: ws.slug }))).json();
    expect(ra.groups.map((g: { slug: string }) => g.slug)).toEqual(["alpha"]);
    expect(ra.root.pages.length).toBe(2);
  });

  it("pages outside scope are 404", async () => {
    const get = (tok: string, path: string) => pageGET(req(tok, `/api/v1/w/${ws.slug}/pages/${path}`), p({ slug: ws.slug, path: path.split("/") }));
    expect((await get(raw["alpha-only"], "alpha/one")).status).toBe(200);
    expect((await get(raw["alpha-only"], "beta/two")).status).toBe(404);
    expect((await get(raw["alpha-only"], "index")).status).toBe(404);
    expect((await get(raw["alpha-only"], "beta/two/history")).status).toBe(404);
    expect((await get(raw["root-alpha"], "index")).status).toBe(200);
    expect((await get(raw.all, "beta/two")).status).toBe(200);
  });

  it("workspace info hides root schema/index revisions without root scope", async () => {
    const a = await (await infoGET(req(raw["alpha-only"], `/api/v1/w/${ws.slug}`), p({ slug: ws.slug }))).json();
    expect(a.schema_revision).toBeNull();
    expect(a.index_revision).toBeNull();
    const all = await (await infoGET(req(raw.all, `/api/v1/w/${ws.slug}`), p({ slug: ws.slug }))).json();
    expect(all.schema_revision).toBeTruthy();
  });

  it("search drops hits outside scope", async () => {
    const s = async (tok: string) =>
      ((await (await searchGET(req(tok, `/api/v1/w/${ws.slug}/search?q=zebrafish`), p({ slug: ws.slug }))).json()).results as { path: string }[]).map((r) => r.path).sort();
    expect(await s(raw.all)).toEqual(["alpha/one", "beta/two", "index"]);
    expect(await s(raw["alpha-only"])).toEqual(["alpha/one"]);
    expect(await s(raw["root-alpha"])).toEqual(["alpha/one", "index"]);
  });

  it("changesets list and detail hide changesets touching other groups", async () => {
    const list = async (tok: string) =>
      ((await (await changesetsGET(req(tok, `/api/v1/w/${ws.slug}/changesets`), p({ slug: ws.slug }))).json()).changesets as { number: number }[]).map((c) => c.number).sort();
    expect(await list(raw.all)).toEqual([1, 2, 3, 4]);
    const ops = ((await (await changesetsGET(req(raw.all, `/api/v1/w/${ws.slug}/changesets`), p({ slug: ws.slug }))).json()).changesets as { ops: number }[]).map((c) => c.ops);
    expect(ops.every((n) => n > 0)).toBe(true);
    expect(await list(raw["alpha-only"])).toEqual([2]); // #1 also creates beta
    expect(await list(raw["root-alpha"])).toEqual([2, 4]);
    const one = (tok: string, n: number) => changesetGET(req(tok, `/api/v1/w/${ws.slug}/changesets/${n}`), p({ slug: ws.slug, number: String(n) }));
    expect((await one(raw["alpha-only"], 2)).status).toBe(200);
    expect((await one(raw["alpha-only"], 3)).status).toBe(404);
    expect((await one(raw["alpha-only"], 1)).status).toBe(404);
  });
});

describe("rate limiting on the API", () => {
  it("returns 429 with Retry-After and X-RateLimit-* once the read budget is spent", async () => {
    process.env.RATE_LIMIT_READ_PER_MIN = "2";
    resetApiLimiters();
    const call = () => treeGET(req(raw.all, `/api/v1/w/${ws.slug}/tree`), p({ slug: ws.slug }));
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    const r = await call();
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(r.headers.get("x-ratelimit-limit")).toBe("2");
    expect(r.headers.get("x-ratelimit-remaining")).toBe("0");
    expect((await r.json()).error.code).toBe("rate_limited");
    // Budgets are per token: another token is unaffected.
    expect((await treeGET(req(raw["alpha-only"], `/api/v1/w/${ws.slug}/tree`), p({ slug: ws.slug }))).status).toBe(200);
    process.env.RATE_LIMIT_READ_PER_MIN = "0";
  });
});
