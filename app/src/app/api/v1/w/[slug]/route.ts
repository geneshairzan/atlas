import { getLivePage } from "@/lib/pages";
import { authenticateApi, canSeeGroup, handle, json, type SlugParams } from "../../_lib/http";

export const GET = handle(async (req: Request, { params }: SlugParams) => {
  const { slug } = await params;
  const auth = await authenticateApi(req, slug, "read");
  const ws = auth.workspace;
  // `schema` and `index` live in root: hidden from tokens restricted to other groups.
  const rootVisible = canSeeGroup(auth, null);
  const [schema, index] = rootVisible ? await Promise.all([getLivePage(ws.id, "schema"), getLivePage(ws.id, "index")]) : [null, null];
  return json({
    name: ws.name,
    slug: ws.slug,
    description: ws.description,
    visibility: ws.visibility,
    require_review: ws.requireReview,
    schema_revision: schema?.revision.id ?? null,
    index_revision: index?.revision.id ?? null,
    access: auth.kind === "token" ? { kind: "token", scopes: auth.token.scopes, groups: auth.token.groupScope } : auth.kind === "user" ? { kind: "user", role: auth.role } : { kind: "anonymous" },
  });
});
