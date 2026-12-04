import { attachmentMarkdown, attachmentUrl } from "@/lib/attachments";
import { authenticateApi, handle, iso, json } from "../../../../_lib/http";
import { loadAttachment } from "./load";

type Params = { params: Promise<{ slug: string; id: string }> };

export const GET = handle(async (req: Request, { params }: Params) => {
  const { slug, id } = await params;
  const auth = await authenticateApi(req, slug, "read");
  const a = await loadAttachment(auth, id);
  return json({
    id: a.id,
    filename: a.filename,
    mime: a.mime,
    size: a.size,
    sha256: a.sha256,
    linked: !!a.firstLinkedAt,
    created_at: iso(a.createdAt),
    url: attachmentUrl(auth.workspace.slug, a.id),
    markdown: attachmentMarkdown(a),
  });
});
