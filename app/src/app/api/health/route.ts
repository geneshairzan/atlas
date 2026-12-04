import { sql } from "drizzle-orm";
import { db } from "@/db";

export const dynamic = "force-dynamic";

/** Liveness + DB check for the container healthcheck. */
export async function GET() {
  try {
    await db.execute(sql`select 1`);
    return Response.json({ status: "ok", db: "connected" });
  } catch (e) {
    console.error("[health] database check failed:", e);
    return Response.json({ status: "error", db: "disconnected" }, { status: 503 });
  }
}
