import { describe, expect, it } from "vitest";
import { buildFolders, findFolder, folderOrder, folderPrefixes } from "../../src/lib/folders";
import { parsePagePath } from "../../src/lib/slug";
import type { TreePage } from "../../src/lib/tree";

const pg = (path: string, title = path.split("/").pop()!): TreePage => ({ id: path, path, slug: path.split("/").pop()!, title, updatedAt: new Date(0) });

describe("folders", () => {
  const pages = [pg("t/zeta"), pg("t/ai-skill/index", "AI Skill"), pg("t/ai-skill/content"), pg("t/ai-skill/sub/deep"), pg("t/alpha")];
  const root = buildFolders("t", pages);

  it("nests pages by path prefix and pulls out folder landings", () => {
    expect(root.pages.map((p) => p.path)).toEqual(["t/zeta", "t/alpha"]);
    expect(root.folders.map((f) => [f.prefix, f.title])).toEqual([["t/ai-skill", "AI Skill"]]);
    const ai = root.folders[0];
    expect(ai.index?.path).toBe("t/ai-skill/index");
    expect(ai.pages.map((p) => p.path)).toEqual(["t/ai-skill/content"]);
    expect(ai.folders[0]).toMatchObject({ prefix: "t/ai-skill/sub", title: "Sub", index: null });
  });
  it("finds folders by exact prefix only", () => {
    expect(findFolder(root, "t/ai-skill/sub")?.prefix).toBe("t/ai-skill/sub");
    expect(findFolder(root, "t/ai-skill/content")).toBeNull();
    expect(findFolder(root, "t/ai")).toBeNull();
  });
  it("orders folders depth-first before pages", () => {
    expect(folderOrder(root).map((e) => e.path)).toEqual([
      "t/ai-skill/index", "t/ai-skill/sub/index", "t/ai-skill/sub/deep", "t/ai-skill/content", "t/zeta", "t/alpha",
    ]);
    expect(folderPrefixes(root)).toEqual(["t/ai-skill", "t/ai-skill/sub"]);
  });
  it("parses page paths up to five segments", () => {
    expect(parsePagePath("g/a/b/c/p")).toEqual({ group: "g", slug: "p" });
    expect(parsePagePath("g/a/b/c/d/p")).toBeNull();
    expect(parsePagePath("g/index/p")).toBeNull();
    expect(parsePagePath("g/a/index")).toEqual({ group: "g", slug: "index" });
  });
});
