import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { changesets } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { previewChangeset } from "@/lib/changesets";
import { authorLabels, visibleChangesets } from "../../../../_lib/changesets";
import { authenticateApi, changesetJson, fileChangeJson, handle, json, requireIdentified } from "../../../../_lib/http";

type Params = { params: Promise<{ slug: string; number: string }> };

export const GET = handle(async (req: Request, { params }: Params) => {
  const { slug, number } = await params;
  const auth = await authenticateApi(req, slug, "read");
  requireIdentified(auth);
  if (!/^\d+$/.test(number)) throw new ApiError(404, "not_found", "Changeset not found");
  const [cs] = await db
    .select()
    .from(changesets)
    .where(and(eq(changesets.workspaceId, auth.workspace.id), eq(changesets.number, Number(number))))
    .limit(1);
  if (!cs || !(await visibleChangesets(auth, [cs])).length) throw new ApiError(404, "not_found", "Changeset not found");
  const [labels, files] = await Promise.all([authorLabels([cs]), previewChangeset(cs.id)]);
  return json({ changeset: changesetJson(cs, labels.get(cs.id)), files: files.map(fileChangeJson) });
});
