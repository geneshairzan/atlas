import { searchPages } from "@/lib/search";
import { authenticateApi, canSeePath, handle, hasGroupScope, json, type SlugParams } from "../../../_lib/http";

export const GET = handle(async (req: Request, { params }: SlugParams) => {
  const { slug } = await params;
  const auth = await authenticateApi(req, slug, "read");
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").slice(0, 200);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 20, 1), 50);
  // Group-restricted tokens: over-fetch, then drop hits outside the token's groups.
  const scoped = hasGroupScope(auth);
  const hits = (await searchPages(auth.workspace.id, q, scoped ? Math.min(limit * 5, 250) : limit)).filter((h) => canSeePath(auth, h.path)).slice(0, limit);
  return json({ query: q, results: hits.map((h) => ({ path: h.path, title: h.title, snippet: h.snippet, rank: Number(h.rank) })) });
});
