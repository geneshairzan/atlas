import { eq } from "drizzle-orm";
import { db } from "@/db";
import { reviewProjects } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { getSessionUser } from "@/lib/auth";
import { projectPath } from "@/lib/reviews";
import { listUserProjects } from "@/lib/review-projects";
import { handle, json } from "../../_lib/http";
import { reviewToken } from "../../_lib/reviews";

export const dynamic = "force-dynamic";

/** Review projects the caller can reach: a project token sees its project; a user key or session sees the user's projects. */
export const GET = handle(async (req: Request) => {
  const token = await reviewToken(req);
  let userId: string;
  if (token) {
    if (token.reviewProjectId) {
      const [p] = await db.select().from(reviewProjects).where(eq(reviewProjects.id, token.reviewProjectId));
      return json({ projects: [{ slug: p.slug, name: p.name, role: null, waiting: null, web_url: projectPath(p.slug) }] });
    }
    if (!token.userId) throw new ApiError(403, "forbidden", "Workspace tokens cannot access review");
    userId = token.userId;
  } else {
    const user = await getSessionUser();
    if (!user) throw new ApiError(401, "unauthorized", "Authentication required");
    userId = user.id;
  }
  const rows = await listUserProjects(userId);
  return json({ projects: rows.map((r) => ({ slug: r.project.slug, name: r.project.name, role: r.role, waiting: r.waiting, web_url: projectPath(r.project.slug) })) });
});
