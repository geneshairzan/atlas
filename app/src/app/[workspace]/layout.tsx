import type { Metadata } from "next";
import { requireWorkspaceAccess, findWorkspaceBySlug, roleAtLeast } from "@/lib/access";
import { SearchBox } from "@/components/reader/SearchBox";
import { ThemeToggle } from "@/components/reader/ThemeToggle";
import { pendingChangesetCount } from "@/components/reader/data";
import "@/styles/reader.css";

type Params = Promise<{ workspace: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { workspace: slug } = await params;
  const { workspace } = await findWorkspaceBySlug(slug);
  if (!workspace) return {};
  const noindex = workspace.noindex || workspace.visibility === "private";
  return {
    title: { default: workspace.name, template: `%s · ${workspace.name}` },
    description: workspace.description || undefined,
    robots: noindex ? { index: false, follow: false } : undefined,
  };
}

/** Workspace shell: header bar (name, search, theme, review/audit/settings, user menu) around every /[workspace] route. */
export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Params }) {
  const { workspace: slug } = await params;
  // Old slug: the layout cannot see the rest of the path, so leave the redirect to the page,
  // which calls requireWorkspaceAccess with its restPath (/old/g/p -> /new/g/p).
  const found = await findWorkspaceBySlug(slug);
  if (!found.workspace && found.redirectTo) return <>{children}</>;
  const { workspace, user, role } = await requireWorkspaceAccess(slug);
  const ws = workspace.slug;
  const canReview = roleAtLeast(role, "reviewer");
  const canAdmin = roleAtLeast(role, "admin");
  const pending = canReview ? await pendingChangesetCount(workspace.id) : 0;

  return (
    <div className="dn-shell">
      <input className="dn-toggle" type="checkbox" id="dn-drawer" aria-hidden="true" tabIndex={-1} />
      <header className="dn-header">
        <div className="dn-header__inner">
          <label className="dn-header__icon-btn dn-header__menu" htmlFor="dn-drawer" aria-label="Open navigation">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M3 6h18v2H3V6m0 5h18v2H3v-2m0 5h18v2H3v-2z" /></svg>
          </label>
          <a className="dn-header__brand" href={`/${ws}`}>
            <span className="dn-header__logo" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M19 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2m-1 18H6V4h12v16M8 6h8v2H8V6m0 4h8v2H8v-2m0 4h5v2H8v-2z" /></svg>
            </span>
            <span className="dn-header__name">{workspace.name}</span>
          </a>
          <span className={`dn-header__badge dn-header__badge--${workspace.visibility}`}>
            {workspace.visibility === "public" ? "Public" : "Private"}
          </span>
          <div className="dn-header__spacer" />
          <SearchBox workspace={ws} />
          <nav className="dn-header__links" aria-label="Workspace">
            {canReview && (
              <a href={`/${ws}/_/review`} className="dn-header__link">
                Review{pending > 0 && <span className="dn-header__count" aria-label={`${pending} pending`}>{pending}</span>}
              </a>
            )}
            {canReview && <a href={`/${ws}/_/audit`} className="dn-header__link">Audit</a>}
            {canAdmin && <a href={`/${ws}/_/settings`} className="dn-header__link">Settings</a>}
          </nav>
          <ThemeToggle />
          {user ? (
            <details className="dn-user">
              <summary className="dn-header__icon-btn" aria-label="Account menu" title={user.email}>
                <span className="dn-user__avatar">{(user.name || user.email).slice(0, 1).toUpperCase()}</span>
              </summary>
              <div className="dn-user__menu">
                <div className="dn-user__who">
                  <strong>{user.name}</strong>
                  <span>{user.email}</span>
                  {role && <span className="dn-badge">{role}</span>}
                </div>
                <a href="/">Your workspaces</a>
                <a href="/account">Account</a>
                {canAdmin && <a href={`/${ws}/_/members`}>Members</a>}
                {canAdmin && <a href={`/${ws}/_/tokens`}>API tokens</a>}
                <form action="/logout" method="post" className="dn-user__signout">
                  <button type="submit">Sign out</button>
                </form>
              </div>
            </details>
          ) : (
            <a className="dn-header__link dn-header__signin" href={`/login?next=${encodeURIComponent(`/${ws}`)}`}>Sign in</a>
          )}
        </div>
      </header>
      <label className="dn-overlay" htmlFor="dn-drawer" aria-hidden="true" />
      <div className="dn-main">{children}</div>
    </div>
  );
}
