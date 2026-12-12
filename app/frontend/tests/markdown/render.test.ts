import { describe, expect, it } from "vitest";
import { renderMarkdown, type RenderContext } from "../../src/lib/markdown";

const ATT = "0b4f6a3c-1d2e-4f5a-8b9c-0d1e2f3a4b5c";
const ctx = (over: Partial<RenderContext> = {}): RenderContext => ({
  workspaceSlug: "ws",
  pagePath: "knowledge/change-detection",
  pageExists: (p) => p !== "missing",
  ...over,
});
const html = (md: string, over: Partial<RenderContext> = {}) => renderMarkdown(md, ctx(over)).html;

describe("frontmatter and title", () => {
  it("strips frontmatter and uses its title", () => {
    const r = renderMarkdown("---\ntitle: Hello\ntags: [a, b]\n---\nBody", ctx());
    expect(r.title).toBe("Hello");
    expect(r.frontmatter.tags).toEqual(["a", "b"]);
    expect(r.html).not.toContain("title:");
    expect(r.hasH1).toBe(false);
  });
  it("falls back to H1 then slug", () => {
    expect(renderMarkdown("# From H1\n\ntext", ctx()).title).toBe("From H1");
    expect(renderMarkdown("text", ctx({ pagePath: "g/my-page" })).title).toBe("My page");
  });
  it("ignores invalid YAML", () => {
    const r = renderMarkdown("---\n: : bad\n  - x\n---\nBody", ctx());
    expect(r.frontmatter).toEqual({});
    expect(r.html).toContain("Body");
  });
});

describe("admonitions", () => {
  it("renders static admonition with custom title", () => {
    const out = html('!!! warning "Careful *now*"\n    Body text.\n\nAfter');
    expect(out).toContain('<div class="admonition warning"><p class="admonition-title">Careful <em>now</em></p><p>Body text.</p></div>');
    expect(out).toContain("<p>After</p>");
  });
  it("uses the type as default title and normalizes aliases", () => {
    expect(html("!!! tip\n    x")).toContain('<p class="admonition-title">Tip</p>');
    expect(html("!!! error\n    x")).toContain('class="admonition danger"');
  });
  it("supports collapsible closed and open", () => {
    expect(html("??? note\n    x")).toMatch(/<details class="admonition note"><summary>Note<\/summary>/);
    expect(html('???+ info "Open"\n    x')).toMatch(/<details class="admonition info" open><summary>Open<\/summary>/);
  });
  it("supports nesting and an empty title", () => {
    const out = html('!!! note\n    outer\n\n    !!! danger ""\n        inner');
    expect(out).toContain('<div class="admonition note">');
    expect(out).toContain('<div class="admonition danger"><p>inner</p></div>');
  });
  it("leaves admonition syntax in code blocks alone", () => {
    const out = html("```\n!!! note\n    x\n```");
    expect(out).toContain("<pre><code>!!! note\n    x\n</code></pre>");
  });
});

describe("Markdown extras", () => {
  it("applies md-button attr lists to links and keeps icons", () => {
    const out = html("[:material-book: Open](products/index.md){ .md-button .md-button--primary }");
    expect(out).toContain('class="md-button md-button--primary"');
    expect(out).toContain('data-icon="material-book"');
    expect(out).not.toContain("{ .md-button");
  });
  it("drops attr classes that are not allowed", () => {
    expect(html("[x](a.md){ .evil }")).not.toContain("evil");
  });
  it("renders grid cards", () => {
    const md = '<div class="grid cards" markdown>\n\n-   :material-x:{ .lg .middle } **A**\n\n    ---\n\n    text\n\n</div>';
    const out = html(md);
    expect(out).toContain('<div class="grid cards"><ul>');
    expect(out).toContain('class="dn-icon dn-icon--material lg middle"');
    expect(out).toContain("<hr>");
  });
  it("renders definition lists", () => {
    expect(html("Term\n:   Definition")).toBe("<dl><dt>Term</dt><dd><p>Definition</p></dd></dl>");
  });
  it("renders footnotes and tables", () => {
    const out = html("A[^1]\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[^1]: note");
    expect(out).toContain("<table>");
    expect(out).toContain('id="user-content-fn-1"');
  });
  it("restores accidental directive syntax as text", () => {
    expect(html("Note:thing at 10:30")).toContain("<p>Note:thing at 10:30</p>");
  });
});

describe("links", () => {
  it("rewrites relative .md links against the page path", () => {
    const out = html("[a](../products/athena.md#x) [b](sar.md) [c](index.md) [d](../index.md)");
    expect(out).toContain('href="/w/ws/products/athena#x"');
    expect(out).toContain('href="/w/ws/knowledge/sar"');
    expect(out).toContain('href="/w/ws/knowledge"');
    expect(out).toContain('href="/w/ws"');
  });
  it("keeps nested folder paths in relative links", () => {
    expect(html("[n](glossary/ndvi.md)")).toContain('href="/w/ws/knowledge/glossary/ndvi"');
  });
  it("renders wikilinks and marks broken ones", () => {
    const out = html("[[glossary/ndvi|NDVI]] and [[missing]]", { pageExists: (p) => p === "glossary/ndvi" });
    expect(out).toContain('<a href="/w/ws/glossary/ndvi" class="dn-wikilink">NDVI</a>');
    expect(out).toContain('class="dn-wikilink dn-broken"');
  });
  it("does not parse wikilinks inside code", () => {
    expect(html("`[[x]]`")).toContain("<code>[[x]]</code>");
  });
  it("rewrites attachment images and file links with metadata", () => {
    const attachments = new Map([[ATT, { filename: "report.pdf", mime: "application/pdf", size: 2048 }]]);
    const out = html(`![a](att:${ATT})\n\n[Report](att:${ATT})`, { attachments });
    expect(out).toContain(`src="/api/v1/w/ws/attachments/${ATT}/raw"`);
    expect(out).toContain('class="dn-file"');
    expect(out).toContain("PDF · 2.0 KB");
  });
  it("marks unknown attachments broken", () => {
    expect(html(`[x](att:${ATT})`, { attachments: new Map() })).toContain("dn-broken");
  });
  it("adds rel to external links", () => {
    expect(html("[x](https://example.com)")).toContain('rel="noopener noreferrer"');
  });
});

describe("sanitizing", () => {
  it("drops raw HTML and javascript: URLs", () => {
    const out = html('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1))');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("onerror");
    expect(out).not.toContain("javascript:");
  });
  it("escapes admonition titles", () => {
    expect(html('!!! note "<b>x</b>"\n    y')).not.toContain("<b>");
  });
});

describe("headings and toc", () => {
  it("collects h2/h3 with ids and adds permalinks", () => {
    const r = renderMarkdown("# T\n\n## Alpha\n\n### Beta\n\n#### Gamma", ctx());
    expect(r.toc).toEqual([
      { id: "alpha", text: "Alpha", depth: 2 },
      { id: "beta", text: "Beta", depth: 3 },
    ]);
    expect(r.html).toContain('<a class="headerlink" href="#alpha"');
    expect(r.hasH1).toBe(true);
  });
  it("excludes the footnotes heading from the toc", () => {
    expect(renderMarkdown("x[^1]\n\n[^1]: y", ctx()).toc).toEqual([]);
  });
});

describe("glossary tooltips", () => {
  const glossary = [
    { term: "NDVI", tooltip: "Normalized Difference Vegetation Index", path: "glossary/ndvi" },
    { term: "change detection", tooltip: "Finding change over time", path: "knowledge/cd" },
  ];
  it("wraps only the first mention, whole words only", () => {
    const out = html("NDVIX no. NDVI yes. NDVI again.", { glossary });
    expect(out.match(/<abbr/g)?.length).toBe(1);
    expect(out).toContain('NDVIX no. <abbr title="Normalized Difference Vegetation Index" class="dn-term">NDVI</abbr> yes. NDVI again.');
  });
  it("is case-insensitive for normal words, skips links/code/headings and the term's own page", () => {
    expect(html("## NDVI\n\n`NDVI` [NDVI](x.md) Change Detection", { glossary })).toContain('<abbr title="Finding change over time" class="dn-term">Change Detection</abbr>');
    expect(html("## NDVI\n\n`NDVI` [NDVI](x.md)", { glossary })).not.toContain("<abbr");
    expect(html("NDVI here", { glossary, pagePath: "glossary/ndvi" })).not.toContain("<abbr");
  });
  it("supports inline abbreviation definitions", () => {
    const out = html("SAR is used.\n\n*[SAR]: Synthetic Aperture Radar");
    expect(out).toContain('<abbr title="Synthetic Aperture Radar" class="dn-term">SAR</abbr>');
    expect(out).not.toContain("*[SAR]");
  });
});
