// Applies Drizzle migrations from ./drizzle. Runs at container start (docker-entrypoint.sh) and via `npm run db:migrate`.
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

try {
  process.loadEnvFile?.(".env");
} catch {
  // .env is optional when the runtime injects env vars (e.g. Dokploy).
}

const clean = (v) => {
  const t = (v || "").trim();
  return (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) ? t.slice(1, -1).trim() : t;
};

const target = (url) => {
  try {
    const u = new URL(url);
    return `${u.hostname}:${u.port || "5432"}/${u.pathname.replace(/^\//, "")}`;
  } catch {
    return "<unparseable DATABASE_URL>";
  }
};

async function main() {
  const url = clean(process.env.DATABASE_URL);
  if (!url) throw new Error("DATABASE_URL environment variable is required");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    for (let i = 1; ; i++) {
      try {
        await sql`select 1`;
        break;
      } catch (err) {
        if (i === 10) throw err;
        console.warn(`[migrate] waiting for PostgreSQL (${target(url)}) [${i}/10]: ${err.code || err.message}`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
    const folder = path.resolve(process.cwd(), "drizzle");
    console.log(`[migrate] applying migrations from ${folder} to ${target(url)}`);
    await migrate(drizzle(sql), { migrationsFolder: folder });
    console.log("[migrate] done");
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error("[migrate] failed:", e);
  process.exit(1);
});
