import { getBuildInfo, CHANGELOG } from "@/lib/changelog";

export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json({ ...getBuildInfo(), entries: CHANGELOG }, { headers: { "Cache-Control": "no-store" } });
}
