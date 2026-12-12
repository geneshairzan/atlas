import { describe, expect, it } from "vitest";
import { checkMagic, ALLOWED_TYPES, sanitizeFilename } from "@/lib/attachments";
import { attachmentRefs, deriveTitle } from "@/lib/changesets/content";

describe("attachment checks", () => {
  it("accepts matching magic bytes and rejects mismatches", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect(checkMagic(png, ALLOWED_TYPES.png)).toBeNull();
    expect(checkMagic(Buffer.from("%PDF-1.7"), ALLOWED_TYPES.png)).not.toBeNull();
    expect(checkMagic(Buffer.from("%PDF-1.7 ..."), ALLOWED_TYPES.pdf)).toBeNull();
    expect(checkMagic(Buffer.from("a,b\n1,2\n"), ALLOWED_TYPES.csv)).toBeNull();
    expect(checkMagic(Buffer.from([0x61, 0, 0x62]), ALLOWED_TYPES.txt)).not.toBeNull();
    const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("[Content_Types].xml word/document.xml")]);
    expect(checkMagic(zip, ALLOWED_TYPES.docx)).toBeNull();
    expect(checkMagic(zip, ALLOWED_TYPES.xlsx)).not.toBeNull();
    expect(checkMagic(Buffer.concat([zip, Buffer.from("word/vbaProject.bin")]), ALLOWED_TYPES.docx)).toMatch(/macro/);
  });

  it("does not allow svg, html or macro formats", () => {
    for (const ext of ["svg", "html", "docm", "xlsm", "pptm", "exe"]) expect(ALLOWED_TYPES[ext]).toBeUndefined();
  });

  it("sanitizes filenames", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("C:\\x\\re\"po<rt>.pdf")).toBe("report.pdf");
    expect(sanitizeFilename(".hidden")).toBe("file.hidden");
  });
});

describe("content helpers", () => {
  it("derives titles", () => {
    expect(deriveTitle("---\ntitle: T\n---\n# H", "s")).toBe("T");
    expect(deriveTitle("```\n# not\n```\n# Real", "s")).toBe("Real");
    expect(deriveTitle("plain", "my-page")).toBe("My page");
  });
  it("finds attachment refs", () => {
    const id = "123e4567-e89b-42d3-a456-426614174000";
    expect(attachmentRefs(`[a](att:${id}) ![b](att:${id.toUpperCase()})`)).toEqual([id]);
  });
});
