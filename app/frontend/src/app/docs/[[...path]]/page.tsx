import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReaderFrame } from "@/components/reader/Article";
import { pagePathToUrl, renderMarkdown } from "@/lib/markdown";
import { DOCS_SLUG, docPathFromSegments, docsOrder, docsStaticParams, docsTree, getDocPage } from "@/lib/docs";

export const dynamic = "force-static";
export const dynamicParams = false;

type Params = Promise<{ path?: string[] }>;

export function generateStaticParams() {
  return docsStaticParams();
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const page = getDocPage(docPathFromSegments((await params).path));
  return page && page.path !== "index" ? { title: page.title } : {};
}

export default async function DocsPage({ params }: { params: Params }) {
  const page = getDocPage(docPathFromSegments((await params).path));
  if (!page) notFound();

  const tree = docsTree();
  const order = docsOrder();
  const titles = new Map(order.map((p) => [p, getDocPage(p)!.title]));
  const r = renderMarkdown(page.content, {
    workspaceSlug: DOCS_SLUG,
    pagePath: page.path,
    pageExists: (p) => titles.has(p),
    pageTitle: (p) => titles.get(p),
    urlBase: "",
  });
  const idx = order.indexOf(page.path);
  const entry = (p: string | undefined) => (p ? { path: p, url: pagePathToUrl(DOCS_SLUG, p, "", ""), title: titles.get(p)! } : null);

  return (
    <ReaderFrame ws={DOCS_SLUG} wsName="Documentation" tree={tree} activePath={page.path} toc={r.toc} prev={entry(order[idx - 1])} next={entry(order[idx + 1])} urlBase="">
      {!r.hasH1 && <h1>{r.title}</h1>}
      <div className="dn-md" dangerouslySetInnerHTML={{ __html: r.html }} />
    </ReaderFrame>
  );
}
