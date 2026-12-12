import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { users, type User } from "@/db/schema";
import { RESERVED_SLUGS, slugify } from "./slug";

/** Root routes and other words that must never be a user handle. */
const RESERVED_USERNAMES = new Set([
  ...RESERVED_SLUGS,
  "atlas", "dashboard", "profile", "me", "auth", "callback", "api", "w", "u",
]);

/** A URL-safe base handle from a display name, then the email local part. */
export function baseUsername(name: string | null | undefined, email: string | null | undefined): string {
  const fromName = slugify(name ?? "", 32);
  // Default handle: email local part with all symbols removed (e.g. genesha.irzan -> geneshairzan).
  const local = (email ?? "").split("@")[0] ?? "";
  const fromEmail = local.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(0, 32);
  const base = fromName || fromEmail || "user";
  return base.length < 3 ? `${base}-atlas`.slice(0, 40) : base;
}

export function validateUsername(username: string): string | null {
  if (username.length < 3 || username.length > 40) return "Username must be 3 to 40 characters.";
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(username) || username.includes("--"))
    return "Use a-z, 0-9 and single hyphens; start and end with a letter or digit.";
  if (RESERVED_USERNAMES.has(username)) return "This username is reserved.";
  return null;
}

async function taken(username: string, excludeUserId?: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(excludeUserId
      ? and(sql`lower(${users.username}) = ${username}`, sql`${users.id} <> ${excludeUserId}`)
      : sql`lower(${users.username}) = ${username}`)
    .limit(1);
  return !!row;
}

/** Pick a free handle: `base`, then `base-2`, `base-3`, ... */
export async function chooseUsername(base: string, excludeUserId?: string): Promise<string> {
  const clean = baseUsername(base, null);
  for (let i = 1; i <= 200; i++) {
    const candidate = i === 1 ? clean : `${clean.slice(0, 35)}-${i}`;
    if (validateUsername(candidate) || (RESERVED_USERNAMES.has(candidate))) continue;
    if (!(await taken(candidate, excludeUserId))) return candidate;
  }
  return `${clean.slice(0, 30)}-${Date.now().toString(36)}`;
}

/**
 * Give a user a handle if they do not have one yet. Safe to call on every sign-in
 * (one read when the handle already exists, one write on the first sign-in).
 */
export async function ensureUsername(user: User): Promise<User> {
  if (user.username) return user;
  const base = baseUsername(user.name, user.email);
  for (let attempt = 0; attempt < 5; attempt++) {
    const username = await chooseUsername(base, user.id);
    try {
      const [updated] = await db
        .update(users)
        .set({ username })
        .where(and(eq(users.id, user.id), isNull(users.username)))
        .returning();
      if (updated) return updated;
    } catch (e) {
      // Unique violation from a concurrent sign-in: pick a different handle and retry.
      if ((e as { code?: string }).code !== "23505") throw e;
      continue;
    }
    // Another request won the race: re-read and use what it set.
    const [fresh] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
    if (fresh?.username) return fresh;
  }
  return user;
}

/** Look up a dashboard by handle, case-insensitively. */
export async function getUserByUsername(username: string): Promise<User | null> {
  const [row] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.username}) = ${username.toLowerCase()}`)
    .limit(1);
  return row ?? null;
}
