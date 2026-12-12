import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(process.cwd(), "../../skills"); // repo-root skills/; tests run from app/frontend
const SKILLS = ["atlas-doc-read", "atlas-doc-write", "atlas-review-read", "atlas-review-write"];
const WRITE_CMD = /\$ATLAS\s+(?:-[wp]\s+\S+\s+)?(submit|new-changeset|upload|review\s+submit)\b/;

describe("ATLAS skills", () => {
  for (const s of SKILLS) {
    it(`${s}: name matches folder and the CLI link resolves`, () => {
      const md = readFileSync(path.join(ROOT, s, "SKILL.md"), "utf8");
      expect(md.match(/^name:\s*(.+)$/m)?.[1].trim()).toBe(s);
      expect(realpathSync(path.join(ROOT, s, "atlas"))).toBe(realpathSync(path.join(ROOT, "_cli/atlas")));
    });
  }

  it("read skills never run a write command", () => {
    for (const s of ["atlas-doc-read", "atlas-review-read"]) expect(readFileSync(path.join(ROOT, s, "SKILL.md"), "utf8")).not.toMatch(WRITE_CMD);
  });

  it("docs site references exist", () => {
    for (const f of ["_cli/reference/api.md", "atlas-doc-write/reference/page-conventions.md"]) expect(existsSync(path.join(ROOT, f))).toBe(true);
  });
});
