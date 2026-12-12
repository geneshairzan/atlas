import "server-only";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments, type Attachment, type Workspace } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { recordAudit, type Actor } from "@/lib/audit";
import { sha256 } from "@/lib/crypto";
import type { RequestMeta } from "@/lib/request";
import { putBlob } from "@/lib/storage";

type Kind = "png" | "jpg" | "gif" | "webp" | "pdf" | "ooxml" | "ole" | "text";
type TypeInfo = { mime: string; kind: Kind; ooxmlDir?: string };

/** PRD ATT-2 allow-list. Macro-enabled formats (docm, xlsm, pptm) and SVG/HTML are not listed, so they are rejected. */
export const ALLOWED_TYPES: Record<string, TypeInfo> = {
  png: { mime: "image/png", kind: "png" },
  jpg: { mime: "image/jpeg", kind: "jpg" },
  jpeg: { mime: "image/jpeg", kind: "jpg" },
  gif: { mime: "image/gif", kind: "gif" },
  webp: { mime: "image/webp", kind: "webp" },
  pdf: { mime: "application/pdf", kind: "pdf" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", kind: "ooxml", ooxmlDir: "word/" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", kind: "ooxml", ooxmlDir: "xl/" },
  pptx: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", kind: "ooxml", ooxmlDir: "ppt/" },
  doc: { mime: "application/msword", kind: "ole" },
  xls: { mime: "application/vnd.ms-excel", kind: "ole" },
  csv: { mime: "text/csv", kind: "text" },
  md: { mime: "text/markdown", kind: "text" },
  markdown: { mime: "text/markdown", kind: "text" },
  txt: { mime: "text/plain", kind: "text" },
};

/** Raster image mimes that may be served inline. */
export const INLINE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const isImageMime = (mime: string) => INLINE_MIMES.has(mime);

export const maxUploadBytes = () => Number(process.env.MAX_UPLOAD_BYTES) || 25 * 1024 * 1024;

const startsWith = (b: Uint8Array, sig: number[], offset = 0) => sig.every((v, i) => b[offset + i] === v);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

function contains(b: Buffer, needle: string) {
  return b.indexOf(Buffer.from(needle, "latin1")) !== -1;
}

/** Magic-byte check. Returns an error message or null. */
export function checkMagic(bytes: Buffer, info: TypeInfo): string | null {
  switch (info.kind) {
    case "png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ? null : "not a PNG file";
    case "jpg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]) ? null : "not a JPEG file";
    case "gif":
      return startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a")) ? null : "not a GIF file";
    case "webp":
      return startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8) ? null : "not a WebP file";
    case "pdf":
      return startsWith(bytes, ascii("%PDF-")) ? null : "not a PDF file";
    case "ole":
      return startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) ? null : "not a legacy Office file";
    case "ooxml":
      if (!startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return "not an Office Open XML file";
      // Zip entry names are stored uncompressed, so a byte search finds them.
      if (!contains(bytes, "[Content_Types].xml") || (info.ooxmlDir && !contains(bytes, info.ooxmlDir))) return "Office file structure does not match its extension";
      if (contains(bytes, "vbaProject.bin")) return "macro-enabled Office files are not allowed";
      return null;
    case "text": {
      if (bytes.includes(0)) return "text file contains binary data";
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return null;
      } catch {
        return "text file is not valid UTF-8";
      }
    }
  }
}

/** Strip directories and control characters; keep it readable. */
export function sanitizeFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f\u007f"<>|]/g, "").trim();
  const clean = base.slice(-200) || "file";
  return clean.startsWith(".") ? `file${clean}` : clean;
}

// ---- Malware scan hook -----------------------------------------------------
export type ScanResult = { ok: true } | { ok: false; reason: string };
export type ScanHook = (bytes: Buffer, info: { filename: string; mime: string; sha256: string }) => Promise<ScanResult>;

// TODO: plug in a real scanner (for example ClamAV via clamd) before loading client data.
let scanHook: ScanHook = async () => ({ ok: true });
export const setScanHook = (hook: ScanHook) => {
  scanHook = hook;
};

export type UploadResult = { attachment: Attachment; deduplicated: boolean };

/** Validate, store and record an attachment. Dedupes by sha256 per workspace. Audited as attachment.upload. */
export async function saveAttachment(ws: Workspace, actor: Actor, file: { name: string; bytes: Buffer }, meta?: RequestMeta): Promise<UploadResult> {
  const filename = sanitizeFilename(file.name);
  const ext = path.extname(filename).slice(1).toLowerCase();
  const info = ALLOWED_TYPES[ext];
  if (!info) throw new ApiError(415, "unsupported_type", `File type '.${ext || "?"}' is not allowed`, { allowed: Object.keys(ALLOWED_TYPES) });
  const max = maxUploadBytes();
  if (file.bytes.length === 0) throw new ApiError(400, "invalid", "File is empty");
  if (file.bytes.length > max) throw new ApiError(413, "too_large", `File exceeds ${max} bytes`, { max_bytes: max });
  const magicError = checkMagic(file.bytes, info);
  if (magicError) throw new ApiError(415, "type_mismatch", `Rejected '${filename}': ${magicError}`);

  const sha = sha256(file.bytes);
  const scan = await scanHook(file.bytes, { filename, mime: info.mime, sha256: sha });
  if (!scan.ok) throw new ApiError(422, "rejected_by_scan", `File rejected by scanner: ${scan.reason}`);

  const findExisting = async () =>
    (await db.select().from(attachments).where(and(eq(attachments.workspaceId, ws.id), eq(attachments.sha256, sha))).limit(1))[0];

  let existing = await findExisting();
  let deduplicated = !!existing;
  if (!existing) {
    const blobKey = await putBlob(sha, file.bytes);
    const inserted = await db
      .insert(attachments)
      .values({
        workspaceId: ws.id,
        sha256: sha,
        filename,
        mime: info.mime,
        size: file.bytes.length,
        blobKey,
        uploadedByType: actor.type,
        uploadedById: actor.type === "system" ? null : actor.id,
      })
      .onConflictDoNothing()
      .returning();
    existing = inserted[0] ?? (await findExisting());
    deduplicated = !inserted[0];
  }
  await recordAudit({
    workspaceId: ws.id,
    actor,
    action: "attachment.upload",
    entityType: "attachment",
    entityId: existing!.id,
    after: { filename, mime: info.mime, size: file.bytes.length, sha256: sha, deduplicated },
    meta,
  });
  return { attachment: existing!, deduplicated };
}

export const attachmentUrl = (slug: string, id: string) => `/api/v1/w/${slug}/attachments/${id}/raw`;
export const attachmentMarkdown = (a: Pick<Attachment, "id" | "filename" | "mime">) =>
  isImageMime(a.mime) ? `![${a.filename.replace(/[\[\]]/g, "")}](att:${a.id})` : `[${a.filename.replace(/[\[\]]/g, "")}](att:${a.id})`;
