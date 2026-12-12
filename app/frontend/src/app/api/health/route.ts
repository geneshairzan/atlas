import { sql } from "drizzle-orm";
import { db } from "@/db";

export const dynamic = "force-dynamic";

/** Liveness + DB check for the container healthcheck. */
export async function GET() {
  try {
    const { BUILD_ID } = await import("@/lib/build");
    await db.execute(sql`select 1`);
    return Response.json({ status: "ok", db: "connected", build_id: BUILD_ID });
  } catch (e) {
    console.error("[health] database check failed:", e);
    return Response.json({ status: "error", db: "disconnected" }, { status: 503 });
  }
}
