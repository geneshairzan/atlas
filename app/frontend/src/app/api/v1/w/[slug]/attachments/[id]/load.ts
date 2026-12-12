import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments } from "@/db/schema";
import { ApiError, type ApiAuth } from "@/lib/access";

/** Attachment in this workspace that the caller may see. Unlinked uploads are hidden from anonymous readers. */
export async function loadAttachment(auth: ApiAuth, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(404, "not_found", "Attachment not found");
  const [a] = await db
    .select()
    .from(attachments)
    .where(and(eq(attachments.id, id), eq(attachments.workspaceId, auth.workspace.id)))
    .limit(1);
  if (!a || (auth.kind === "anonymous" && !a.firstLinkedAt)) throw new ApiError(404, "not_found", "Attachment not found");
  return a;
}
