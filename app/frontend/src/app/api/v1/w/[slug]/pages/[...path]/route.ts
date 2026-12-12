import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { changesets, revisions } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { getLivePage } from "@/lib/pages";
import { authenticateApi, canSeePath, handle, iso, json } from "../../../../_lib/http";

type Params = { params: Promise<{ slug: string; path: string[] }> };

/**
 * GET /pages/{path}            live page
 * GET /pages/{path}?revision=  a past revision (uuid or number) of that page
 * GET /pages/{path}/history    revision list (also ?history=1). A real page named "history" wins.
 */
export const GET = handle(async (req: Request, { params }: Params) => {
  const { slug, path: segs } = await params;
  const auth = await authenticateApi(req, slug, "read");
  const ws = auth.workspace;
  const url = new URL(req.url);
  let pagePath = segs.map(decodeURIComponent).join("/");
  let wantHistory = url.searchParams.get("history") === "1";

  let live = await getLivePage(ws.id, pagePath);
  if (!wantHistory && !live && segs.length >= 2 && segs.at(-1) === "history") {
    wantHistory = true;
    pagePath = segs.slice(0, -1).map(decodeURIComponent).join("/");
    live = await getLivePage(ws.id, pagePath);
  }
  // Outside a group-restricted token's scope: same answer as a missing page.
  if (!live || !canSeePath(auth, live.page.path)) throw new ApiError(404, "not_found", `Page '${pagePath}' not found`);
  const { page, revision } = live;

  if (wantHistory) {
    const rows = await db
      .select({ id: revisions.id, number: revisions.number, path: revisions.path, title: revisions.title, deleted: revisions.deleted, createdAt: revisions.createdAt, changesetNumber: changesets.number, message: changesets.message })
      .from(revisions)
      .innerJoin(changesets, eq(changesets.id, revisions.changesetId))
      .where(eq(revisions.pageId, page.id))
      .orderBy(desc(revisions.number));
    return json({
      path: page.path,
      revisions: rows.map((r) => ({
        revision_id: r.id,
        number: r.number,
        path: r.path,
        title: r.title,
        deleted: r.deleted,
        created_at: iso(r.createdAt),
        changeset: r.changesetNumber,
        message: r.message,
      })),
    });
  }

  let rev = revision;
  const wanted = url.searchParams.get("revision");
  if (wanted) {
    const cond = /^\d+$/.test(wanted) ? eq(revisions.number, Number(wanted)) : /^[0-9a-f-]{36}$/i.test(wanted) ? eq(revisions.id, wanted) : null;
    if (!cond) throw new ApiError(400, "invalid", "revision must be a revision id or number");
    const [r] = await db.select().from(revisions).where(and(eq(revisions.pageId, page.id), cond)).limit(1);
    if (!r) throw new ApiError(404, "not_found", "Revision not found");
    rev = r;
  }
  return json({
    path: page.path,
    title: rev.title,
    revision_id: rev.id,
    number: rev.number,
    is_head: rev.id === page.headRevisionId,
    content: rev.content,
    created_at: iso(page.createdAt),
    updated_at: iso(rev.createdAt),
  });
});

