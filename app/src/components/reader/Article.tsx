import { fmList, fmString, type RenderResult } from "@/lib/markdown";
import { pagePathToUrl } from "@/lib/markdown";
import { TocFollow } from "./TocFollow";
import { BackToTop } from "./BackToTop";
import { Nav } from "./Nav";
import type { NavEntry } from "./data";
import type { WorkspaceTree } from "@/lib/tree";

/** Three-column reader layout: nav | content | toc. */
export function ReaderFrame({
  ws, wsName, tree, activePath, toc, children, prev, next, urlBase,
}: {
  ws: string; wsName: string; tree: WorkspaceTree; activePath: string | null;
  toc: RenderResult["toc"]; children: React.ReactNode; prev?: NavEntry | null; next?: NavEntry | null; urlBase?: string;
}) {
  return (
    <>
      <div className="dn-reader">
        <aside className="dn-reader__nav">
          <Nav ws={ws} wsName={wsName} tree={tree} activePath={activePath} urlBase={urlBase} />
        </aside>
        <main className="dn-reader__content">
          <article className="dn-content">{children}</article>
        </main>
        <aside className="dn-reader__toc">{toc.length > 0 && <TocFollow items={toc} />}</aside>
      </div>
      <BackToTop />
      {(prev || next) && (
        <footer className="dn-footer-nav">
          <div className="dn-footer-nav__inner">
            {prev ? (
              <a className="dn-footer-nav__link dn-footer-nav__link--prev" href={prev.url} rel="prev">
                <span className="dn-footer-nav__dir">Previous</span>
                <span className="dn-footer-nav__title">← {prev.title}</span>
              </a>
            ) : <span />}
            {next ? (
              <a className="dn-footer-nav__link dn-footer-nav__link--next" href={next.url} rel="next">
                <span className="dn-footer-nav__dir">Next</span>
                <span className="dn-footer-nav__title">{next.title} →</span>
              </a>
            ) : <span />}
          </div>
        </footer>
      )}
    </>
  );
}

/** Frontmatter strip: tags and updated (other keys are agent bookkeeping and stay hidden). */
export function MetaStrip({ frontmatter }: { frontmatter: Record<string, unknown> }) {
  const tags = fmList(frontmatter.tags);
  const updated = fmString(frontmatter.updated);
  if (!tags.length && !updated) return null;
  return (
    <div className="dn-meta">
      {tags.map((t) => <span key={t} className="dn-meta__tag">{t}</span>)}
      {updated && <span className="dn-meta__updated">Updated {updated}</span>}
    </div>
  );
}

export function Backlinks({ ws, links, urlBase }: { ws: string; links: { path: string; title: string }[]; urlBase?: string }) {
  if (!links.length) return null;
  return (
    <section className="dn-backlinks" aria-label="Linked from">
      <h2 className="dn-backlinks__title">Linked from</h2>
      <ul>
        {links.map((l) => <li key={l.path}><a href={pagePathToUrl(ws, l.path, "", urlBase)}>{l.title}</a></li>)}
      </ul>
    </section>
  );
}
