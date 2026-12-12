import type { Metadata } from "next";
import { requireWorkspaceAccess } from "@/lib/access";
import { searchPages } from "@/lib/search";
import { pagePathToUrl } from "@/lib/markdown";
import { getTree } from "@/components/reader/data";
import { ReaderFrame } from "@/components/reader/Article";

export const metadata: Metadata = { title: "Search" };

type Props = { params: Promise<{ username: string; workspace: string }>; searchParams: Promise<{ q?: string | string[] }> };

export default async function SearchPage({ params, searchParams }: Props) {
  const { username: owner, workspace: slug } = await params;
  const base = `/${owner}/${slug}`;
  const sp = await searchParams;
  const q = (Array.isArray(sp.q) ? sp.q[0] : sp.q ?? "").slice(0, 200);
  const { workspace } = await requireWorkspaceAccess(slug, { restPath: q ? `_/search?q=${encodeURIComponent(q)}` : "_/search" });
  const ws = workspace.slug;
  const [tree, hits] = await Promise.all([getTree(workspace.id), q.trim() ? searchPages(workspace.id, q, 50) : Promise.resolve([])]);

  return (
    <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath={null} toc={[]}>
      <h1>Search</h1>
      <form className="dn-search-page__form" action={`${base}/search`} role="search">
        <input className="dn-input" type="search" name="q" defaultValue={q} placeholder="Search this workspace" aria-label="Search query" autoFocus />
        <button className="dn-btn dn-btn--primary" type="submit">Search</button>
      </form>
      {q.trim() && (
        <p className="dn-muted">
          {hits.length === 0 ? "No matching pages." : `${hits.length} matching page${hits.length === 1 ? "" : "s"}`}
        </p>
      )}
      <ol className="dn-search-results">
        {hits.map((h) => (
          <li key={h.path} className="dn-search-results__item">
            <a href={pagePathToUrl(ws, h.path)} className="dn-search-results__title">{h.title}</a>
            <div className="dn-search-results__path">{h.path}</div>
            {/* snippet is HTML-escaped in searchPages, only <mark> is restored */}
            <p className="dn-search-results__snippet" dangerouslySetInnerHTML={{ __html: h.snippet }} />
          </li>
        ))}
      </ol>
    </ReaderFrame>
  );
}
