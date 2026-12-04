import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "./src/db";
import { changesets, members, users, workspaces } from "./src/db/schema";
import postgres from "postgres";

async function main() {
  const [u] = await db.select().from(users).limit(1);
  const rows = await db.select({ id: workspaces.id }).from(members)
    .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
    .where(and(eq(members.userId, u.id), isNull(workspaces.deletedAt)));
  const ids = rows.map(r => r.id);

  const q = db.select({
    workspaceId: changesets.workspaceId,
    total: sql<number>`count(*)::int`,
    last: sql<Date | null>`max(${changesets.createdAt})`,
  }).from(changesets).where(inArray(changesets.workspaceId, ids)).groupBy(changesets.workspaceId);

  const built = q.toSQL();
  console.log("SQL:", built.sql);
  console.log("PARAMS:", built.params);

  const raw1 = await db.execute(sql.raw(built.sql));
  console.log("db.execute types:", raw1.map((r: any) => [typeof r.last, r.last instanceof Date, String(r.last)]));

  const client = postgres(process.env.DATABASE_URL!);
  const r2 = await client.unsafe(built.sql, built.params as any);
  console.log("unsafe() types:", r2.map((x: any) => [typeof x.last, x.last instanceof Date, String(x.last)]));
  const r3 = await client.unsafe(built.sql, built.params as any).values();
  console.log("unsafe().values types:", r3.map((x: any) => [typeof x[2], x[2] instanceof Date, String(x[2])]));
  console.log("columns:", r2.columns.map((c: any) => ({ name: c.name, type: c.type, parser: c.parser?.name })));
  await client.end();
  process.exit(0);
}
main();
