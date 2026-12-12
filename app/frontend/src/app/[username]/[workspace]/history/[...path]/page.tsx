import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { revisions } from "@/db/schema";
import { requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { parsePagePath } from "@/lib/slug";
import { pagePathToUrl, renderMarkdown } from "@/lib/markdown";
import { existingPaths, findPageForHistory, formatDateTime, getAttachmentMeta, getRevisionList, getTree } from "@/components/reader/data";
import { ReaderFrame } from "@/components/reader/Article";
import { RevisionDiff } from "@/components/reader/RevisionDiff";

export const metadata: Metadata = { title: "History" };

type Props = {
  params: Promise<{ username: string; workspace: string; path: string[] }>;
  searchParams: Promise<{ rev?: string; from?: string; to?: string }>;
};

const num = (v?: string) => (v && /^\d+$/.test(v) ? Number(v) : null);

export default async function HistoryPage({ params, searchParams }: Props) {
  const { username: owner, workspace: slug, path: segs } = await params;
  const sp = await searchParams;
  const path = segs.map((s) => decodeURIComponent(s)).join("/");
  if (!parsePagePath(path)) notFound();
  const { workspace, role } = await requireWorkspaceAccess(slug, { restPath: `history/${path}` });
  const ws = workspace.slug;
  const base = `/${owner}/${ws}`;
  const urlBase = `/${owner}`;
  const page = await findPageForHistory(workspace.id, path);
  if (!page) notFound();

  const [tree, list] = await Promise.all([getTree(workspace.id), getRevisionList(page.id)]);
  if (!list.length) notFound();
  const isMember = !!role;
  const canReview = roleAtLeast(role, "reviewer");
  const historyBase = `${base}/history/${path}`;

  const loadContent = async (n: number) => {
    const [r] = await db.select({ content: revisions.content }).from(revisions).where(and(eq(revisions.pageId, page.id), eq(revisions.number, n))).limit(1);
    return r?.content ?? null;
  };

  const revN = num(sp.rev);
  const from = num(sp.from);
  const to = num(sp.to);

  let body: React.ReactNode = null;
  if (from !== null && to !== null) {
    const [a, b] = await Promise.all([loadContent(from), loadContent(to)]);
    if (a === null || b === null) notFound();
    body = <RevisionDiff oldText={a} newText={b} oldLabel={`Revision ${from}`} newLabel={`Revision ${to}`} />;
  } else if (revN !== null) {
    const content = await loadContent(revN);
    if (content === null) notFound();
    const exists = existingPaths(tree);
    const r = renderMarkdown(content, {
      workspaceSlug: ws,
      pagePath: path,
      pageExists: (p) => exists.has(p),
      attachments: await getAttachmentMeta(workspace.id, content),
      urlBase,
    });
    body = (
      <>
        <div className="dn-banner dn-banner--warn">
          You are viewing revision {revN}.{" "}
          {page.deletedAt ? "This page has been deleted." : <a href={pagePathToUrl(ws, page.path, "", urlBase)}>Go to the current version</a>}
          {revN > 1 && <> · <a href={`${historyBase}?from=${revN - 1}&to=${revN}`}>Changes in this revision</a></>}
        </div>
        <div className="dn-md dn-md--old" dangerouslySetInnerHTML={{ __html: r.html }} />
      </>
    );
  }

  return (
    <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath={page.deletedAt ? null : page.path} toc={[]} urlBase={urlBase}>
      <h1>History: {page.title}</h1>
      <p className="dn-muted">
        <code>{path}</code>
        {page.deletedAt ? " · deleted" : <> · <a href={pagePathToUrl(ws, page.path, "", urlBase)}>View current page</a></>}
      </p>

      {body}

      <form className="dn-history__compare" action={historyBase}>
        <label>
          Compare
          <select className="dn-select" name="from" defaultValue={String(from ?? Math.max(1, list[0].number - 1))}>
            {list.map((r) => <option key={r.id} value={r.number}>Revision {r.number}</option>)}
          </select>
        </label>
        <label>
          with
          <select className="dn-select" name="to" defaultValue={String(to ?? list[0].number)}>
            {list.map((r) => <option key={r.id} value={r.number}>Revision {r.number}</option>)}
          </select>
        </label>
        <button className="dn-btn dn-btn--sm" type="submit">Show diff</button>
      </form>

      <table className="dn-table dn-history">
        <thead>
          <tr><th>Revision</th><th>Date</th><th>Changeset</th>{isMember && <th>Author</th>}<th /></tr>
        </thead>
        <tbody>
          {list.map((r) => (
            <tr key={r.id} className={revN === r.number ? "is-current" : undefined}>
              <td>
                <a href={`${historyBase}?rev=${r.number}`}>{r.number}</a>
                {r.deleted && <span className="dn-badge dn-badge--danger"> deleted</span>}
                {r.path !== path && <span className="dn-hint"> at {r.path}</span>}
              </td>
              <td>{formatDateTime(r.createdAt)}</td>
              <td>
                {canReview ? <a href={`${base}/review/${r.changesetNumber}`}>#{r.changesetNumber}</a> : `#${r.changesetNumber}`}
                <div className="dn-hint">{r.message}</div>
              </td>
              {isMember && <td>{r.authorLabel}</td>}
              <td>{r.number > 1 && <a href={`${historyBase}?from=${r.number - 1}&to=${r.number}`}>Diff</a>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ReaderFrame>
  );
}
