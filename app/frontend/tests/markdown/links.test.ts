import { describe, expect, it } from "vitest";
import { extractAttachmentIds, extractPageLinks, pagePathToUrl, parseWikilink, resolveRelativeLink } from "../../src/lib/markdown/links";
import { glossaryTermFromPage, firstParagraphText } from "../../src/lib/markdown/glossary";
import { preprocess } from "../../src/lib/markdown/preprocess";

describe("links helpers", () => {
  it("maps page paths to URLs", () => {
    expect(pagePathToUrl("ws", "index")).toBe("/w/ws");
    expect(pagePathToUrl("ws", "g/index")).toBe("/w/ws/g");
    expect(pagePathToUrl("ws", "g/p", "x")).toBe("/w/ws/g/p#x");
  });
  it("resolves relative links", () => {
    expect(resolveRelativeLink("../a.md", "g/p")).toEqual({ path: "a", hash: "" });
    expect(resolveRelativeLink("b.md#h", "g/p")).toEqual({ path: "g/b", hash: "#h" });
    expect(resolveRelativeLink("g2/", "p")).toEqual({ path: "g2/index", hash: "" });
    expect(resolveRelativeLink("https://x.com/a.md", "p")).toBeNull();
    expect(resolveRelativeLink("image.png", "p")).toBeNull();
    expect(resolveRelativeLink("#top", "p")).toBeNull();
  });
  it("resolves relative links inside nested folders", () => {
    expect(resolveRelativeLink("b.md", "g/a/b/p")).toEqual({ path: "g/a/b/b", hash: "" });
    expect(resolveRelativeLink("../c/", "g/a/b/p")).toEqual({ path: "g/a/c/index", hash: "" });
    expect(resolveRelativeLink("../../x.md", "g/a/b/p")).toEqual({ path: "g/x", hash: "" });
  });
  it("parses wikilinks", () => {
    expect(parseWikilink("g/p#h|Label")).toEqual({ path: "g/p", hash: "#h", label: "Label" });
    expect(parseWikilink("p.md")).toEqual({ path: "p", hash: "", label: null });
  });
  it("extracts outgoing page links for backlinks", () => {
    const links = extractPageLinks("[a](../x.md) [[g/y]] [e](https://e.com) ![i](att:abc)", "g/p");
    expect(links.sort()).toEqual(["g/y", "x"]);
  });
  it("extracts attachment ids", () => {
    const id = "0b4f6a3c-1d2e-4f5a-8b9c-0d1e2f3a4b5c";
    expect(extractAttachmentIds(`![a](att:${id}) [b](att:${id.toUpperCase()})`)).toEqual([id]);
  });
});

describe("glossary terms", () => {
  it("prefers abbr + expansion from frontmatter", () => {
    const t = glossaryTermFromPage("glossary/ndvi", "ndvi", "---\ntitle: NDVI\nabbr: NDVI\nexpansion: Normalized Difference Vegetation Index\n---\n# NDVI\n\nLong text.");
    expect(t).toEqual({ term: "NDVI", tooltip: "Normalized Difference Vegetation Index", path: "glossary/ndvi" });
  });
  it("falls back to title and first paragraph", () => {
    const t = glossaryTermFromPage("glossary/aoi", "aoi", "# Area of interest\n\n!!! note\n    skip\n\nThe region you **watch**, see [x](y.md).\n\nMore.");
    expect(t?.term).toBe("Area of interest");
    expect(t?.tooltip).toBe("The region you watch, see x.");
  });
  it("first paragraph skips headings", () => {
    expect(firstParagraphText("# H\n\nFirst line\nsecond line\n\nNext")).toBe("First line second line");
  });
});

describe("preprocess", () => {
  it("gives outer containers longer fences", () => {
    const { text } = preprocess("!!! note\n    !!! tip\n        x");
    expect(text).toContain("::::admonition{type=note mode=static}");
    expect(text).toContain(":::admonition{type=tip mode=static}");
  });
  it("collects abbreviation lines", () => {
    const { text, abbreviations } = preprocess("a\n*[AOI]: Area of Interest\n");
    expect(abbreviations.get("AOI")).toBe("Area of Interest");
    expect(text).not.toContain("*[AOI]");
  });
});
