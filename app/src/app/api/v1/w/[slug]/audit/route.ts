import { ApiError, roleAtLeast } from "@/lib/access";
import { authenticateApi, errorResponse } from "../../../_lib/http";
import { CSV_HEADER, csvRow, iterateAudit, jsonRow, parseAuditFilters } from "@/components/review/audit-query";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/w/{slug}/audit
 * Auth: token with "read" scope, or session member with role >= reviewer.
 * Filters: actor, action (prefix), path, from, to (YYYY-MM-DD, UTC).
 * No format: paged JSON `{events, next_before}` (`limit` 1..1000, default 100; `before` = id cursor).
 * format=json | csv: full export, streamed as a download.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await params;
    const auth = await authenticateApi(req, slug, "read");
    if (auth.kind === "anonymous") throw new ApiError(401, "unauthorized", "Authentication required");
    if (auth.kind === "user" && !roleAtLeast(auth.role, "reviewer")) throw new ApiError(403, "forbidden", "Reviewer role required");
    // The audit log spans every group; a group-limited token must not read it.
    if (auth.kind === "token" && auth.token.groupScope) throw new ApiError(403, "forbidden", "Group-limited tokens cannot read the audit log");
    const ws = auth.workspace;

    const url = new URL(req.url);
    const filters = parseAuditFilters(url.searchParams);
    const format = url.searchParams.get("format");
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === "csv" || format === "json") {
      const enc = new TextEncoder();
      const isCsv = format === "csv";
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            if (isCsv) controller.enqueue(enc.encode(CSV_HEADER.join(",") + "\r\n"));
            else controller.enqueue(enc.encode("["));
            let first = true;
            for await (const batch of iterateAudit(ws.id, filters)) {
              const chunk = isCsv
                ? batch.map((r) => csvRow(r) + "\r\n").join("")
                : batch.map((r) => (first ? ((first = false), "") : ",") + JSON.stringify(jsonRow(r))).join("");
              controller.enqueue(enc.encode(chunk));
            }
            if (!isCsv) controller.enqueue(enc.encode("]"));
            controller.close();
          } catch (e) {
            controller.error(e);
          }
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": isCsv ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="dnotes-audit-${ws.slug}-${stamp}.${format}"`,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    if (format) throw new ApiError(400, "invalid", "format must be json or csv");

    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit")) || 100));
    const beforeRaw = url.searchParams.get("before");
    const before = beforeRaw ? Number(beforeRaw) : undefined;
    if (before !== undefined && !Number.isInteger(before)) throw new ApiError(400, "invalid", "before must be an integer id");
    const it = iterateAudit(ws.id, filters, limit, before);
    const first = await it.next();
    const rows = first.done ? [] : first.value;
    await it.return(undefined);
    return Response.json(
      { events: rows.map(jsonRow), next_before: rows.length === limit ? rows[rows.length - 1].id : null },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}
