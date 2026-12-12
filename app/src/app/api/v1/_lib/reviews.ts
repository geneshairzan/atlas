import "server-only";
import { ApiError } from "@/lib/access";
import { getWorkspaceOwnerUsername, workspacePath } from "@/lib/workspace-owner";
import { reviewPath } from "@/lib/reviews";
import { authenticateApi, hasGroupScope, requireIdentified } from "./http";

/**
 * Reviews are members-only, even in a public workspace (no anonymous reads).
 * Group-scoped tokens are limited to wiki groups and cannot reach reviews.
 */
export async function reviewAuth(req: Request, slug: string, scope: "read" | "write") {
  const auth = await authenticateApi(req, slug, scope);
  if (auth.kind === "anonymous") throw new ApiError(404, "not_found", "Not found");
  requireIdentified(auth);
  if (hasGroupScope(auth)) throw new ApiError(403, "forbidden", "Group-scoped tokens cannot access reviews");
  const base = workspacePath(await getWorkspaceOwnerUsername(auth.workspace), auth.workspace.slug);
  return { auth, url: (taskId: string) => reviewPath(base, taskId) };
}
