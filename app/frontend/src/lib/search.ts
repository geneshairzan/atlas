import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";

export type SearchHit = { path: string; title: string; snippet: string; rank: number };

/** Full-text search over live pages' head revisions. Snippet has <mark> highlights (HTML-escaped content). */
export async function searchPages(workspaceId: string, q: string, limit = 20): Promise<SearchHit[]> {
  const query = q.trim();
  if (!query) return [];
  const rows = await db.execute<SearchHit>(sql`
    with q as (select websearch_to_tsquery('simple', ${query}) as tsq)
    select p.path, p.title,
      ts_headline('simple', r.content, q.tsq, 'StartSel=<mark>,StopSel=</mark>,MaxWords=30,MinWords=10,MaxFragments=2') as snippet,
      ts_rank(setweight(to_tsvector('simple', p.title), 'A') || to_tsvector('simple', r.content), q.tsq) as rank
    from pages p
    join revisions r on r.id = p.head_revision_id, q
    where p.workspace_id = ${workspaceId} and p.deleted_at is null
      and (setweight(to_tsvector('simple', p.title), 'A') || to_tsvector('simple', r.content)) @@ q.tsq
    order by rank desc
    limit ${limit}`);
  // ts_headline does not escape HTML: escape everything, then restore <mark>.
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return [...rows].map((r) => ({
    ...r,
    snippet: esc(r.snippet).replace(/&lt;mark&gt;/g, "<mark>").replace(/&lt;\/mark&gt;/g, "</mark>"),
  }));
}
