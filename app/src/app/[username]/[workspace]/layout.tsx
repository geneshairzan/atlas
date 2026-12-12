import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { resolveOwnerWorkspace, workspacePath } from "@/lib/workspace-owner";
import { SearchBox } from "@/components/reader/SearchBox";
import { ThemeToggle } from "@/components/reader/ThemeToggle";
import { pendingChangesetCount } from "@/components/reader/data";
import { AtlasBrand } from "@/components/brand/Logo";
import { pendingReviewCount } from "@/lib/reviews";
import "@/styles/reader.css";

type Params = Promise<{ username: string; workspace: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { workspace: slug } = await params;
  const { resolveOwnerWorkspace: resolve } = await import("@/lib/workspace-owner");
  const r = await resolve((await params).username, slug);
  const ws = r.workspace;
  if (!ws) return {};
  const noindex = ws.noindex || ws.visibility === "private";
  return {
    title: { default: ws.name, template: `%s · ${ws.name}` },
    description: ws.description || undefined,
    robots: noindex ? { index: false, follow: false } : undefined,
  };
}

/** GitHub-style workspace shell: /{owner}/{slug} with reader nav, search, review/audit/settings, user menu. */
export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Params }) {
  const { username: ownerParam, workspace: slug } = await params;
  const r = await resolveOwnerWorkspace(ownerParam, slug);
  if (!r.workspace) {
    if (r.redirectTo) redirect(r.redirectTo);
    const { notFound } = await import("next/navigation");
    return notFound();
  }
  const workspace = r.workspace;
  // Canonical owner check: /wrong-owner/slug -> /owner/slug (preserves rest via page redirect).
  if (r.owner && ownerParam.toLowerCase() !== r.owner.toLowerCase()) {
    redirect(workspacePath(r.owner, workspace.slug));
  }
  const { user, role } = await requireWorkspaceAccess(workspace.slug);
  const ws = workspace.slug;
  const owner = r.owner;
  const base = workspacePath(owner, ws);
  const canReview = roleAtLeast(role, "reviewer");
  const canAdmin = roleAtLeast(role, "admin");
  const isMember = role !== null;
  const [pending, pendingRfcs] = canReview ? await Promise.all([pendingChangesetCount(workspace.id), pendingReviewCount(workspace.id)]) : [0, 0];

  return (
    <div className="dn-shell">
      <input className="dn-toggle" type="checkbox" id="dn-drawer" aria-hidden="true" tabIndex={-1} />
      <header className="dn-header">
        <div className="dn-header__inner">
          <label className="dn-header__icon-btn dn-header__menu" htmlFor="dn-drawer" aria-label="Open navigation">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M3 6h18v2H3V6m0 5h18v2H3v-2m0 5h18v2H3v-2z" /></svg>
          </label>
          <AtlasBrand href={base} section={workspace.name} className="dn-header__brand" markSize={18} />
          <span className={`dn-header__badge dn-header__badge--${workspace.visibility}`}>
            {workspace.visibility === "public" ? "Public" : "Private"}
          </span>
          <div className="dn-header__spacer" />
          <SearchBox workspace={ws} base={base} />
          <nav className="dn-header__links" aria-label="Workspace">
            {canReview && (
              <a href={`${base}/review`} className="dn-header__link">
                Review{pending > 0 && <span className="dn-header__count" aria-label={`${pending} pending`}>{pending}</span>}
              </a>
            )}
            {isMember && (
              <a href={`${base}/rfcs`} className="dn-header__link">
                RFCs{pendingRfcs > 0 && <span className="dn-header__count" aria-label={`${pendingRfcs} waiting`}>{pendingRfcs}</span>}
              </a>
            )}
            {canReview && <a href={`${base}/audit`} className="dn-header__link">Audit</a>}
            {canAdmin && <a href={`${base}/settings`} className="dn-header__link">Settings</a>}
          </nav>
          <ThemeToggle />
          {user ? (
            <details className="dn-user">
              <summary className="dn-header__icon-btn" aria-label="Account menu" title={user.username ? `@${user.username} · ${user.email}` : user.email}>
                <span className="dn-user__avatar">{(user.name || user.email).slice(0, 1).toUpperCase()}</span>
              </summary>
              <div className="dn-user__menu">
                <div className="dn-user__who">
                  <strong>{user.name}</strong>
                  {user.username && <span>@{user.username}</span>}
                  <span>{user.email}</span>
                  {role && <span className="dn-badge">{role}</span>}
                </div>
                <a href={user.username ? `/${user.username}` : "/account"}>Your dashboard</a>
                <a href="/account">Account &amp; keys</a>
                {canAdmin && <a href={`${base}/members`}>Members</a>}
                {canAdmin && <a href={`${base}/tokens`}>Workspace keys</a>}
                <form action="/logout" method="post" className="dn-user__signout">
                  <button type="submit">Sign out</button>
                </form>
              </div>
            </details>
          ) : (
            <a className="dn-header__link dn-header__signin" href={`/login?next=${encodeURIComponent(base)}`}>Sign in</a>
          )}
        </div>
      </header>
      <label className="dn-overlay" htmlFor="dn-drawer" aria-hidden="true" />
      <div className="dn-main">{children}</div>
    </div>
  );
}
