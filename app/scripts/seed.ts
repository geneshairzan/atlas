/**
 * Idempotent dev seed. Identity comes from SENTRA.
 * - Owner: SEED_OWNER_EMAIL, looked up in SENTRA through the admin API (SENTRA_URL + SENTRA_API_KEY).
 *   The local user is bound to the SENTRA id, so the owner can sign in straight away.
 * - Workspace "demo" (public, review on) owned by that user
 * - Write token "seed-writer" for demo, printed once when created
 * Usage: SEED_OWNER_EMAIL=you@example.com npm run db:seed
 *        SEED_ROTATE_TOKEN=1 ...   revokes "seed-writer" and prints a new one
 */
import "dotenv/config";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../src/db";
import { apiTokens, auditEvents, members, users, workspaces } from "../src/db/schema";
import { newApiToken } from "../src/lib/crypto";
import { findSentraUserByEmail } from "../src/lib/sentra-admin";

const DEMO_SLUG = "demo";
const TOKEN_NAME = "seed-writer";
const appUrl = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
const system = { actorType: "system" as const, actorId: null, actorLabel: "seed" };

async function main() {
  const email = (process.env.SEED_OWNER_EMAIL ?? "").trim().toLowerCase();
  if (!email) throw new Error("Set SEED_OWNER_EMAIL to the email of an existing SENTRA account.");
  const su = await findSentraUserByEmail(email);
  if (!su) throw new Error(`No SENTRA account with email ${email}. Create it in SENTRA first.`);
  let [admin] = await db.select().from(users).where(eq(users.sentraId, su.id)).limit(1);
  if (!admin) {
    [admin] = await db.insert(users).values({ sentraId: su.id, email, name: su.name || email, avatarUrl: su.avatarUrl }).returning();
    await db.insert(auditEvents).values({ ...system, workspaceId: null, action: "user.create", entityType: "user", entityId: admin.id, after: { email, sentraId: su.id } });
    console.log(`created user   ${email} (SENTRA ${su.id})`);
  } else console.log(`user exists    ${email}`);

  // Demo workspace
  let [ws] = await db.select().from(workspaces).where(eq(workspaces.slug, DEMO_SLUG)).limit(1);
  if (!ws) {
    [ws] = await db.insert(workspaces).values({
      name: "Demo", slug: DEMO_SLUG, description: "Demo workspace", visibility: "public", requireReview: true, createdBy: admin.id,
    }).returning();
    await db.insert(auditEvents).values({ ...system, workspaceId: ws.id, action: "workspace.create", entityType: "workspace", entityId: ws.id,
      after: { name: ws.name, slug: ws.slug, visibility: ws.visibility, requireReview: ws.requireReview } });
    console.log(`created workspace  ${appUrl}/${DEMO_SLUG}`);
  } else {
    console.log(`workspace exists   ${appUrl}/${DEMO_SLUG}${ws.deletedAt ? " (soft-deleted)" : ""}`);
  }
  const [m] = await db.select().from(members).where(and(eq(members.workspaceId, ws.id), eq(members.userId, admin.id))).limit(1);
  if (!m) {
    await db.insert(members).values({ workspaceId: ws.id, userId: admin.id, role: "owner" });
    await db.insert(auditEvents).values({ ...system, workspaceId: ws.id, action: "member.add", entityType: "member", entityId: admin.id, after: { email, role: "owner" } });
  }

  // Write token
  let [tok] = await db.select().from(apiTokens)
    .where(and(eq(apiTokens.workspaceId, ws.id), eq(apiTokens.name, TOKEN_NAME), isNull(apiTokens.revokedAt))).limit(1);
  if (tok && process.env.SEED_ROTATE_TOKEN) {
    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, tok.id));
    await db.insert(auditEvents).values({ ...system, workspaceId: ws.id, action: "token.revoke", entityType: "api_token", entityId: tok.id, before: { name: tok.name, prefix: tok.prefix } });
    tok = undefined as unknown as typeof tok;
  }
  if (!tok) {
    const t = newApiToken();
    const [row] = await db.insert(apiTokens).values({
      workspaceId: ws.id, name: TOKEN_NAME, tokenHash: t.hash, prefix: t.prefix, scopes: ["read", "write"], createdBy: admin.id,
    }).returning();
    await db.insert(auditEvents).values({ ...system, workspaceId: ws.id, action: "token.create", entityType: "api_token", entityId: row.id,
      after: { name: TOKEN_NAME, prefix: t.prefix, scopes: ["read", "write"], groupScope: null } });
    console.log(`created token  ${TOKEN_NAME}: ${t.raw}`);
    console.log(`  export DNOTES_URL=${appUrl} DNOTES_WORKSPACE=${DEMO_SLUG} DNOTES_TOKEN=${t.raw}`);
  } else {
    console.log(`token exists   ${TOKEN_NAME} (${tok.prefix}…). Set SEED_ROTATE_TOKEN=1 to issue a new one.`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
