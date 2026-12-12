import type { WorkspaceTree } from "@/lib/tree";
import { pagePathToUrl } from "@/lib/markdown";
import { buildFolders, type FolderNode } from "@/lib/folders";

/**
 * Left navigation (navigation.sections + navigation.indexes):
 * home and root pages first, then one always-expanded section per group whose label links to its landing.
 * Folders inside a group are collapsible; the one holding the active page starts open.
 */
export function Nav({ ws, wsName, tree, activePath, urlBase }: { ws: string; wsName: string; tree: WorkspaceTree; activePath: string | null; urlBase?: string }) {
  const item = (path: string, title: string) => {
    const active = activePath === path;
    return (
      <li key={path} className={`dn-nav__item${active ? " is-active" : ""}`}>
        <a href={pagePathToUrl(ws, path, "", urlBase)} aria-current={active ? "page" : undefined}>{title}</a>
      </li>
    );
  };
  const folder = (f: FolderNode) => {
    const landing = `${f.prefix}/index`;
    const open = !!activePath && activePath.startsWith(`${f.prefix}/`);
    return (
      <li key={f.prefix} className="dn-nav__folder">
        <details open={open}>
          <summary className={`dn-nav__folder-label${activePath === landing ? " is-active" : ""}`}>
            <a href={pagePathToUrl(ws, landing, "", urlBase)} aria-current={activePath === landing ? "page" : undefined}>{f.title}</a>
          </summary>
          {contents(f)}
        </details>
      </li>
    );
  };
  const contents = (f: FolderNode) =>
    f.folders.length + f.pages.length > 0 && (
      <ul className="dn-nav__list">
        {f.folders.map(folder)}
        {f.pages.map((p) => item(p.path, p.title))}
      </ul>
    );
  return (
    <nav className="dn-nav" aria-label="Navigation">
      <label className="dn-nav__title" htmlFor="dn-drawer">{wsName}</label>
      <ul className="dn-nav__list">
        {item("index", tree.root.index?.title ?? "Home")}
        {tree.root.pages.map((p) => item(p.path, p.title))}
        {tree.groups.map((g) => {
          const landing = `${g.slug}/index`;
          const inSection = activePath === landing || g.pages.some((p) => p.path === activePath);
          return (
            <li key={g.id} className={`dn-nav__section${inSection ? " is-open" : ""}`}>
              <a className={`dn-nav__section-label${activePath === landing ? " is-active" : ""}`} href={pagePathToUrl(ws, landing, "", urlBase)}>
                {g.index?.title ?? g.name}
              </a>
              {contents(buildFolders(g.slug, g.pages))}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
