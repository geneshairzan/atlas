import { INLINE_MIMES } from "@/lib/attachments";
import { ApiError } from "@/lib/access";
import { readBlob } from "@/lib/storage";
import { authenticateApi, handle } from "../../../../../_lib/http";
import { loadAttachment } from "../load";

type Params = { params: Promise<{ slug: string; id: string }> };

const contentDisposition = (inline: boolean, filename: string) => {
  const fallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
};

export const GET = handle(async (req: Request, { params }: Params) => {
  const { slug, id } = await params;
  const auth = await authenticateApi(req, slug, "read");
  const a = await loadAttachment(auth, id);
  let bytes: Buffer;
  try {
    bytes = await readBlob(a.blobKey);
  } catch {
    throw new ApiError(404, "not_found", "Attachment file is missing");
  }
  const inline = INLINE_MIMES.has(a.mime);
  const etag = `"${a.sha256}"`;
  const headers: Record<string, string> = {
    "Content-Type": a.mime.startsWith("text/") ? `${a.mime}; charset=utf-8` : a.mime,
    "Content-Length": String(bytes.length),
    "Content-Disposition": contentDisposition(inline, a.filename),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    ETag: etag,
    "Cache-Control": auth.workspace.visibility === "public" && a.firstLinkedAt ? "public, max-age=3600" : "private, max-age=0, must-revalidate",
  };
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(bytes), { status: 200, headers });
});
