import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkDirective from "remark-directive";
import remarkRehype from "remark-rehype";
import rehypeSanitize from "rehype-sanitize";
import rehypeSlug from "rehype-slug";
import rehypeStringify from "rehype-stringify";
import { preprocess } from "./preprocess";
import { splitFrontmatter, deriveTitle, type Frontmatter } from "./frontmatter";
import { remarkAtlas } from "./remark-atlas";
import { rehypeGlossary, rehypeHeadings, rehypeLinks, type AttachmentMeta, type TocItem } from "./rehype-atlas";
import { sanitizeSchema } from "./sanitize";
import type { GlossaryTerm } from "./glossary";

export type { TocItem, AttachmentMeta } from "./rehype-atlas";
export type { GlossaryTerm } from "./glossary";
export type { Frontmatter } from "./frontmatter";
export { splitFrontmatter, deriveTitle, humanizeSlug, fmList, fmString } from "./frontmatter";
export { glossaryTermFromPage, firstParagraphText } from "./glossary";
export { pagePathToUrl, resolveRelativeLink, extractPageLinks, extractAttachmentIds, parseWikilink, pageDir } from "./links";

export type RenderContext = {
  workspaceSlug: string;
  /** Current page path ("slug", "group/slug" or nested); used to resolve relative links. */
  pagePath: string;
  /** Used to mark broken internal links. Omit to skip the check. */
  pageExists?: (path: string) => boolean;
  /** Title of a live page; labels unlabelled wikilinks. Omit to show the path. */
  pageTitle?: (path: string) => string | undefined;
  /** Metadata for att:<uuid> references (id lowercased). */
  attachments?: Map<string, AttachmentMeta>;
  /** Terms from the workspace's `glossary` group. */
  glossary?: GlossaryTerm[];
  /** URL prefix for internal links. Default "/w"; the docs site passes "". */
  urlBase?: string;
};

export type RenderResult = {
  html: string;
  toc: TocItem[];
  frontmatter: Frontmatter;
  title: string;
  /** True when the body has its own `# H1` (the page view should not add another). */
  hasH1: boolean;
};

/** Render a page's Markdown to sanitized HTML. Pure and deterministic. */
export function renderMarkdown(content: string, ctx: RenderContext): RenderResult {
  const { frontmatter, body } = splitFrontmatter(content);
  const slug = ctx.pagePath.split("/").pop() ?? ctx.pagePath;
  const title = deriveTitle(frontmatter, body, slug);
  const { text, abbreviations } = preprocess(body);
  const toc: TocItem[] = [];
  const glossary: GlossaryTerm[] = [
    ...(ctx.glossary ?? []),
    ...[...abbreviations].map(([term, tooltip]) => ({ term, tooltip, path: `${ctx.pagePath}#abbr` })),
  ];
  const rctx = { ...ctx, glossary, toc };

  const file = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkDirective)
    .use(remarkAtlas, { source: text })
    .use(remarkRehype)
    .use(rehypeSanitize, sanitizeSchema)
    .use(rehypeSlug)
    .use(rehypeHeadings, rctx)
    .use(rehypeLinks, rctx)
    .use(rehypeGlossary, rctx)
    .use(rehypeStringify)
    .processSync(text);

  const html = String(file);
  return { html, toc, frontmatter, title, hasH1: /<h1[\s>]/.test(html) };
}
