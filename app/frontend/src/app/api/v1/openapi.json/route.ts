import { openapiSpec } from "@/lib/openapi";

/** OpenAPI 3.1 description of /api/v1. Public. */
export const dynamic = "force-static";

export function GET() {
  return Response.json(openapiSpec, { headers: { "Cache-Control": "public, max-age=300" } });
}
