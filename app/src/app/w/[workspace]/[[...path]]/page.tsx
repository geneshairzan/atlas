import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireWorkspaceAccess, findWorkspaceBySlug, roleAtLeast } from "@/lib/access";
import { getLivePage } from "@/lib/pages";
import { renderMarkdown, pagePathToUrl, humanizeSlug } from "@/lib/markdown";
import {
  existingPaths, formatDate, formatDateTime, getAttachmentMeta, getBacklinks, getGlossary,
  getRevisionInfo, getTree, navOrder, resolveRoute,
} from "@/components/reader/data";
import { Backlinks, MetaStrip, ReaderFrame } from "@/components/reader/Article";

type Props = { params: Promise<{ workspace: string; path?: string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { workspace: slug, path = [] } = await params;
  const { workspace } = await findWorkspaceBySlug(slug);
  if (!workspace || workspace.visibility === "private") return {}; // do not leak private titles to metadata
  const tree = await getTree(workspace.id);
  const route = resolveRoute(workspace.slug, tree, path);
  if (route.kind === "page") {
    const live = await getLivePage(workspace.id, route.path);
    if (live && route.path !== "index") return { title: live.page.title };
  }
  if (route.kind === "group") return { title: tree.groups.find((g) => g.slug === route.groupSlug)?.name };
  return {};
}

export default async function ReaderPage({ params }: Props) {
  const { workspace: slug, path = [] } = await params;
  const { workspace, role } = await requireWorkspaceAccess(slug, { restPath: path.join("/") });
  const ws = workspace.slug;
  const tree = await getTree(workspace.id);
  const route = resolveRoute(ws, tree, path);
  const order = navOrder(ws, tree);
  const isAdmin = roleAtLeast(role, "admin");

  if (route.kind === "redirect") redirect(route.to);
  if (route.kind === "notfound") notFound();

  if (route.kind === "home") {
    return (
      <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath="index" toc={[]} next={order[1] ?? null}>
        <h1>{workspace.name}</h1>
        {workspace.description && <p className="dn-lead">{workspace.description}</p>}
        {isAdmin && (
          <div className="dn-banner">
            This workspace has no home page yet. Content arrives through the API: create a token in{" "}
            <a href={`/w/${ws}/_/tokens`}>API tokens</a> and let your agent write an <code>index</code> page.
          </div>
        )}
        <AutoList ws={ws} tree={tree} />
      </ReaderFrame>
    );
  }

  if (route.kind === "group") {
    const g = tree.groups.find((x) => x.slug === route.groupSlug)!;
    const landing = `${g.slug}/index`;
    const idx = order.findIndex((e) => e.path === landing);
    return (
      <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath={landing} toc={[]} prev={order[idx - 1] ?? null} next={order[idx + 1] ?? null}>
        <h1>{g.name}</h1>
        {g.description && <p className="dn-lead">{g.description}</p>}
        {g.pages.length === 0 ? (
          <p className="dn-muted">No pages in this group yet.</p>
        ) : (
          <table className="dn-auto-list">
            <thead><tr><th>Page</th><th>Updated</th></tr></thead>
            <tbody>
              {g.pages.map((p) => (
                <tr key={p.id}><td><a href={pagePathToUrl(ws, p.path)}>{p.title}</a></td><td>{formatDate(p.updatedAt)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </ReaderFrame>
    );
  }

  const live = await getLivePage(workspace.id, route.path);
  if (!live) notFound();
  const { page, revision } = live;

  const exists = existingPaths(tree);
  const titles = new Map<string, string>(
    [tree.root.index, ...tree.root.pages, ...tree.groups.flatMap((g) => [g.index, ...g.pages])]
      .filter((p): p is NonNullable<typeof p> => !!p)
      .map((p) => [p.path, p.title]),
  );
  const [glossary, attachments, backlinks, info] = await Promise.all([
    getGlossary(workspace.id),
    getAttachmentMeta(workspace.id, revision.content),
    getBacklinks(workspace.id, page.path),
    getRevisionInfo(revision.id),
  ]);
  const r = renderMarkdown(revision.content, {
    workspaceSlug: ws,
    pagePath: page.path,
    pageExists: (p) => exists.has(p),
    pageTitle: (p) => titles.get(p),
    attachments,
    glossary,
  });
  const idx = order.findIndex((e) => e.path === page.path);
  const historyUrl = `/w/${ws}/_/history/${page.path}`;

  return (
    <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath={page.path} toc={r.toc} prev={idx > 0 ? order[idx - 1] : null} next={idx >= 0 ? order[idx + 1] ?? null : null}>
      <div className="dn-content__actions">
        <a href={historyUrl} className="dn-content__action" title="Page history">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M13.5 8H12v5l4.28 2.54.72-1.21-3.5-2.08V8M13 3a9 9 0 0 0-9 9H1l3.96 4.03L9 12H6a7 7 0 0 1 7-7 7 7 0 0 1 7 7 7 7 0 0 1-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.896 8.896 0 0 0 13 21a9 9 0 0 0 9-9 9 9 0 0 0-9-9" /></svg>
        </a>
      </div>
      {!r.hasH1 && <h1>{r.title || humanizeSlug(page.slug)}</h1>}
      <MetaStrip frontmatter={r.frontmatter} />
      <div className="dn-md" dangerouslySetInnerHTML={{ __html: r.html }} />
      <Backlinks ws={ws} links={backlinks} />
      <div className="dn-source-fact">
        <span>Last updated {formatDateTime(revision.createdAt)}</span>
        <span> · </span>
        <a href={historyUrl}>Revision {revision.number}</a>
        {info && role && (
          <>
            <span> · </span>
            {roleAtLeast(role, "reviewer") ? (
              <a href={`/w/${ws}/_/review/${info.changesetNumber}`}>Changeset #{info.changesetNumber}</a>
            ) : (
              <span>Changeset #{info.changesetNumber}</span>
            )}
            <span> by {info.authorLabel}</span>
          </>
        )}
      </div>
    </ReaderFrame>
  );
}

function AutoList({ ws, tree }: { ws: string; tree: Awaited<ReturnType<typeof getTree>> }) {
  if (!tree.root.pages.length && !tree.groups.length) return <p className="dn-muted">No pages yet.</p>;
  return (
    <div className="dn-auto-grid">
      {tree.root.pages.length > 0 && (
        <div className="dn-auto-card">
          <h2>Pages</h2>
          <ul>{tree.root.pages.map((p) => <li key={p.id}><a href={pagePathToUrl(ws, p.path)}>{p.title}</a></li>)}</ul>
        </div>
      )}
      {tree.groups.map((g) => (
        <div className="dn-auto-card" key={g.id}>
          <h2><a href={pagePathToUrl(ws, `${g.slug}/index`)}>{g.name}</a></h2>
          {g.description && <p className="dn-muted">{g.description}</p>}
          <ul>
            {g.pages.slice(0, 8).map((p) => <li key={p.id}><a href={pagePathToUrl(ws, p.path)}>{p.title}</a></li>)}
            {g.pages.length > 8 && <li><a href={pagePathToUrl(ws, `${g.slug}/index`)}>All {g.pages.length} pages →</a></li>}
          </ul>
        </div>
      ))}
    </div>
  );
}
