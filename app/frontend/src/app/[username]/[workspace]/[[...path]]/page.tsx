import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { resolveOwnerWorkspace, workspacePath, workspacePagePath, workspaceSystemUrl } from "@/lib/workspace-owner";
import { getLivePage } from "@/lib/pages";
import { renderMarkdown, pagePathToUrl, humanizeSlug } from "@/lib/markdown";
import {
  existingPaths, formatDate, formatDateTime, getAttachmentMeta, getBacklinks, getGlossary,
  getRevisionInfo, getTree, navOrder, resolveRoute,
} from "@/components/reader/data";
import { Backlinks, MetaStrip, ReaderFrame } from "@/components/reader/Article";
import { buildFolders, findFolder } from "@/lib/folders";

type Props = { params: Promise<{ username: string; workspace: string; path?: string[] }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { username: owner, workspace: slug, path = [] } = await params;
  const r = await resolveOwnerWorkspace(owner, slug);
  const workspace = r.workspace;
  if (!workspace || workspace.visibility === "private") return {};
  const tree = await getTree(workspace.id);
  const route = resolveRoute(workspace.slug, tree, path, r.owner ? `/${r.owner}` : "/w");
  if (route.kind === "page") {
    const live = await getLivePage(workspace.id, route.path);
    if (live && route.path !== "index") return { title: live.page.title };
  }
  if (route.kind === "group") return { title: tree.groups.find((g) => g.slug === route.groupSlug)?.name };
  if (route.kind === "folder") return { title: humanizeSlug(route.prefix.slice(route.prefix.lastIndexOf("/") + 1)) };
  return {};
}

export default async function ReaderPage({ params, searchParams }: Props) {
  const { username: ownerParam, workspace: slug, path = [] } = await params;
  // Legacy _/ prefix (no longer used): strip it and redirect to the clean URL.
  if (path[0] === "_") {
    const clean = path.slice(1);
    const suffix = clean.length ? `/${clean.map(encodeURIComponent).join("/")}` : "";
    const sp = searchParams ? await searchParams : {};
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(sp)) {
      if (Array.isArray(v)) v.forEach((x) => x !== undefined && qs.append(k, x));
      else if (v !== undefined) qs.append(k, v);
    }
    redirect(`/${encodeURIComponent(ownerParam)}/${encodeURIComponent(slug)}${suffix}${qs.toString() ? `?${qs.toString()}` : ""}`);
  }
  const r = await resolveOwnerWorkspace(ownerParam, slug);
  if (!r.workspace) {
    if (r.redirectTo) {
      const rest = path.length ? `/${path.join("/")}` : "";
      redirect(`${r.redirectTo}${rest}`);
    }
    notFound();
  }
  const { workspace } = r;
  if (r.owner && ownerParam.toLowerCase() !== r.owner.toLowerCase()) {
    const rest = path.length ? `/${path.join("/")}` : "";
    redirect(`${workspacePath(r.owner, workspace.slug)}${rest}`);
  }
  const { role } = await requireWorkspaceAccess(workspace.slug, { restPath: path.join("/") });
  const ws = workspace.slug;
  const owner = r.owner;
  const base = workspacePath(owner, ws);
  const tree = await getTree(workspace.id);
  // resolveRoute and navOrder append "/{ws}" themselves, so they take the owner-level base.
  const urlBase = owner ? `/${owner}` : "/w";
  const route = resolveRoute(ws, tree, path, urlBase);
  const order = navOrder(ws, tree, urlBase);
  const isAdmin = roleAtLeast(role, "admin");

  if (route.kind === "redirect") redirect(route.to);
  if (route.kind === "notfound") notFound();

  if (route.kind === "home") {
    return (
      <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath="index" toc={[]} next={order[1] ?? null} urlBase={urlBase}>
        <h1>{workspace.name}</h1>
        {workspace.description && <p className="dn-lead">{workspace.description}</p>}
        {isAdmin && (
          <div className="dn-banner">
            This workspace has no home page yet. Content arrives through the API: create a token in{" "}
            <a href={workspaceSystemUrl(owner, ws, "tokens")}>API tokens</a> and let your agent write an <code>index</code> page.
          </div>
        )}
        <AutoList ws={ws} tree={tree} urlBase={urlBase} />
      </ReaderFrame>
    );
  }

  if (route.kind === "group") {
    const g = tree.groups.find((x) => x.slug === route.groupSlug)!;
    const landing = `${g.slug}/index`;
    const idx = order.findIndex((e) => e.path === landing);
    return (
      <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath={landing} toc={[]} prev={order[idx - 1] ?? null} next={order[idx + 1] ?? null} urlBase={urlBase}>
        <h1>{g.name}</h1>
        {g.description && <p className="dn-lead">{g.description}</p>}
        {g.pages.length === 0 ? (
          <p className="dn-muted">No pages in this group yet.</p>
        ) : (
          <table className="dn-auto-list">
            <thead><tr><th>Page</th><th>Updated</th></tr></thead>
            <tbody>
              {g.pages.map((p) => (
                <tr key={p.id}><td><a href={pagePathToUrl(ws, p.path, "", urlBase)}>{p.title}</a></td><td>{formatDate(p.updatedAt)}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </ReaderFrame>
    );
  }

  if (route.kind === "folder") {
    const g = tree.groups.find((x) => x.slug === route.groupSlug)!;
    const f = findFolder(buildFolders(g.slug, g.pages), route.prefix)!;
    const landing = `${f.prefix}/index`;
    const idx = order.findIndex((e) => e.path === landing);
    return (
      <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath={landing} toc={[]} prev={order[idx - 1] ?? null} next={order[idx + 1] ?? null} urlBase={urlBase}>
        <h1>{f.title}</h1>
        <table className="dn-auto-list">
          <thead><tr><th>Page</th><th>Updated</th></tr></thead>
          <tbody>
            {f.folders.map((sub) => (
              <tr key={sub.prefix}><td><a href={pagePathToUrl(ws, `${sub.prefix}/index`, "", urlBase)}>{sub.title}/</a></td><td /></tr>
            ))}
            {f.pages.map((p) => (
              <tr key={p.id}><td><a href={pagePathToUrl(ws, p.path, "", urlBase)}>{p.title}</a></td><td>{formatDate(p.updatedAt)}</td></tr>
            ))}
          </tbody>
        </table>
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
  const render = renderMarkdown(revision.content, {
    workspaceSlug: ws,
    pagePath: page.path,
    pageExists: (p) => exists.has(p),
    pageTitle: (p) => titles.get(p),
    attachments,
    glossary,
    urlBase,
  });
  const idx = order.findIndex((e) => e.path === page.path);
  const historyUrl = `${base}/history/${page.path}`;

  return (
    <ReaderFrame ws={ws} wsName={workspace.name} tree={tree} activePath={page.path} toc={render.toc} prev={idx > 0 ? order[idx - 1] : null} next={idx >= 0 ? order[idx + 1] ?? null : null} urlBase={urlBase}>
      <div className="dn-content__actions">
        <a href={historyUrl} className="dn-content__action" title="Page history">
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M13.5 8H12v5l4.28 2.54.72-1.21-3.5-2.08V8M13 3a9 9 0 0 0-9 9H1l3.96 4.03L9 12H6a7 7 0 0 1 7-7 7 7 0 0 1 7 7 7 7 0 0 1-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.896 8.896 0 0 0 13 21a9 9 0 0 0 9-9 9 9 0 0 0-9-9" /></svg>
        </a>
      </div>
      {!render.hasH1 && <h1>{render.title || humanizeSlug(page.slug)}</h1>}
      <MetaStrip frontmatter={render.frontmatter} />
      <div className="dn-md" dangerouslySetInnerHTML={{ __html: render.html }} />
      <Backlinks ws={ws} links={backlinks} urlBase={urlBase} />
      <div className="dn-source-fact">
        <span>Last updated {formatDateTime(revision.createdAt)}</span>
        <span> · </span>
        <a href={historyUrl}>Revision {revision.number}</a>
        {info && role && (
          <>
            <span> · </span>
            {roleAtLeast(role, "reviewer") ? (
              <a href={`${base}/review/${info.changesetNumber}`}>Changeset #{info.changesetNumber}</a>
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

function AutoList({ ws, tree, urlBase }: { ws: string; tree: Awaited<ReturnType<typeof getTree>>; urlBase?: string }) {
  if (!tree.root.pages.length && !tree.groups.length) return <p className="dn-muted">No pages yet.</p>;
  return (
    <div className="dn-auto-grid">
      {tree.root.pages.length > 0 && (
        <div className="dn-auto-card">
          <h2>Pages</h2>
          <ul>{tree.root.pages.map((p) => <li key={p.id}><a href={pagePathToUrl(ws, p.path, "", urlBase)}>{p.title}</a></li>)}</ul>
        </div>
      )}
      {tree.groups.map((g) => (
        <div className="dn-auto-card" key={g.id}>
          <h2><a href={pagePathToUrl(ws, `${g.slug}/index`, "", urlBase)}>{g.name}</a></h2>
          {g.description && <p className="dn-muted">{g.description}</p>}
          <ul>
            {g.pages.slice(0, 8).map((p) => <li key={p.id}><a href={pagePathToUrl(ws, p.path, "", urlBase)}>{p.title}</a></li>)}
            {g.pages.length > 8 && <li><a href={pagePathToUrl(ws, `${g.slug}/index`, "", urlBase)}>All {g.pages.length} pages →</a></li>}
          </ul>
        </div>
      ))}
    </div>
  );
}
