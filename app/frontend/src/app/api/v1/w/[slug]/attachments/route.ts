import { ApiError } from "@/lib/access";
import { attachmentMarkdown, attachmentUrl, maxUploadBytes, saveAttachment } from "@/lib/attachments";
import { requestMetaFrom } from "@/lib/request";
import { roleAtLeast } from "@/lib/access";
import { assertSameOrigin, authenticateApi, handle, json, requireIdentified, type SlugParams } from "../../../_lib/http";

/** POST multipart/form-data with field `file`. */
export const POST = handle(async (req: Request, { params }: SlugParams) => {
  const { slug } = await params;
  const auth = await authenticateApi(req, slug, "write");
  requireIdentified(auth);
  assertSameOrigin(req, auth);
  if (auth.kind === "user" && !roleAtLeast(auth.role, "admin")) throw new ApiError(403, "forbidden", "Only workspace admins can upload directly; agents upload with an API token");

  const len = Number(req.headers.get("content-length"));
  if (len && len > maxUploadBytes() + 64 * 1024) throw new ApiError(413, "too_large", `File exceeds ${maxUploadBytes()} bytes`, { max_bytes: maxUploadBytes() });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError(400, "invalid", "Expected multipart/form-data with a 'file' field");
  }
  const file = form.get("file");
  if (!file || typeof file === "string") throw new ApiError(400, "invalid", "Missing 'file' field");
  const bytes = Buffer.from(await file.arrayBuffer());
  const { attachment: a, deduplicated } = await saveAttachment(auth.workspace, auth.actor, { name: file.name, bytes }, requestMetaFrom(req));
  return json(
    {
      id: a.id,
      filename: a.filename,
      mime: a.mime,
      size: a.size,
      sha256: a.sha256,
      deduplicated,
      url: attachmentUrl(auth.workspace.slug, a.id),
      markdown: attachmentMarkdown(a),
    },
    deduplicated ? 200 : 201,
  );
});
