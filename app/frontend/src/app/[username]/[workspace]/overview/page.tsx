import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getWorkspaceDetail } from "@/lib/dashboard";
import { getRole, requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { resolveOwnerWorkspace, workspacePath } from "@/lib/workspace-owner";
import { formatDateTime } from "@/lib/format";
import { ROLE_LABEL } from "@/lib/workspaces";
import { PendingTable, RecentFeed, Stat } from "../../_components/DashboardUI";
import "@/styles/dashboard.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Workspace overview" };

export default async function WorkspaceOverviewPage({ params }: { params: Promise<{ username: string; workspace: string }> }) {
  const { username: ownerParam, workspace: slug } = await params;
  const r = await resolveOwnerWorkspace(ownerParam, slug);
  if (!r.workspace) {
    if (r.redirectTo) redirect(`${r.redirectTo}/overview`);
    notFound();
  }
  if (r.owner && ownerParam.toLowerCase() !== r.owner.toLowerCase()) {
    redirect(`${workspacePath(r.owner, r.workspace.slug)}/overview`);
  }
  const me = await getSessionUser();
  if (!me) redirect(`/login?next=${encodeURIComponent(`${workspacePath(r.owner, r.workspace.slug)}/overview`)}`);

  const { workspace: ws } = await requireWorkspaceAccess(r.workspace.slug);
  const detail = await getWorkspaceDetail(me.id, ws.slug);
  if (!detail) {
    // Not a member: send to reader (public) or 404 (private handled by requireWorkspaceAccess).
    redirect(workspacePath(r.owner, ws.slug));
  }

  const { role, pages, changesets, pendingCount, lastActivity, pending, recent } = detail;
  const viewerRole = role ?? await getRole(ws.id, me.id);
  const canReview = roleAtLeast(viewerRole, "reviewer");
  const canAdmin = roleAtLeast(viewerRole, "admin");
  const base = workspacePath(r.owner, ws.slug);
  const initial = (ws.name || ws.slug).slice(0, 1).toUpperCase();

  return (
    <main className="dash">
      <nav className="dash-crumbs" aria-label="Breadcrumb">
        <Link href={base}>← {ws.name}</Link>
      </nav>

      <header className="dash-wshead">
        <span className="dash-wshead__avatar" aria-hidden="true">{initial}</span>
        <div className="dash-wshead__who">
          <h1>{ws.name} · Overview</h1>
          <div className="dash-wshead__meta">
            <span className="dash-ws-card__slug">{base}</span>
            <span className={`dash-pill ${ws.visibility === "public" ? "dash-pill--ok" : ""}`}>{ws.visibility}</span>
            <span className="dash-pill">{ROLE_LABEL[role]}</span>
          </div>
          {ws.description && <p className="dash-wshead__desc">{ws.description}</p>}
        </div>
        <div className="dash-wshead__actions">
          <Link href={base} className="dash-btn dash-btn--primary">View workspace →</Link>
        </div>
      </header>

      <section className="dash-stats" aria-label="Summary">
        <Stat label="Pages" value={pages} />
        <Stat label="Changesets" value={changesets} />
        <Stat label="Pending review" value={pendingCount} accent={pendingCount > 0} />
        <Stat label="Last activity" value={formatDateTime(lastActivity)} text />
      </section>

      {canReview && (
        <section className="dash-section">
          <div className="dash-section__head">
            <h2>Pending review</h2>
            <span className="dash-hint">
              {pendingCount ? `${pendingCount} changeset${pendingCount === 1 ? "" : "s"} waiting for a decision.` : "Nothing waiting in this workspace."}
            </span>
            {pendingCount > 0 && <Link href={`${base}/review`} className="dash-section__link">Review queue →</Link>}
          </div>
          <PendingTable items={pending} showWorkspace={false} />
        </section>
      )}

      <section className="dash-section">
        <div className="dash-section__head">
          <h2>Recent changes</h2>
          <span className="dash-hint">The latest changesets in this workspace.</span>
        </div>
        <RecentFeed items={recent} />
      </section>

      <section className="dash-section">
        <div className="dash-section__head">
          <h2>Manage</h2>
          <span className="dash-hint">Settings and tools for this workspace.</span>
        </div>
        <div className="dash-links">
          {canReview && (
            <Link href={`${base}/review`} className="dash-linkcard">
              <strong>Review queue</strong>
              <span>Approve, request changes or reject pending changesets.</span>
            </Link>
          )}
          {canReview && (
            <Link href={`${base}/audit`} className="dash-linkcard">
              <strong>Audit log</strong>
              <span>Every change in this workspace, with who made it and when.</span>
            </Link>
          )}
          {canAdmin && (
            <Link href={`${base}/settings`} className="dash-linkcard">
              <strong>General settings</strong>
              <span>Name, slug, visibility and review rules.</span>
            </Link>
          )}
          {canAdmin && (
            <Link href={`${base}/members`} className="dash-linkcard">
              <strong>Members &amp; invites</strong>
              <span>Roles and pending invitations.</span>
            </Link>
          )}
          {canAdmin && (
            <Link href={`${base}/tokens`} className="dash-linkcard">
              <strong>API tokens</strong>
              <span>Keys agents use to write into this workspace.</span>
            </Link>
          )}
          <Link href={base} className="dash-linkcard">
            <strong>View workspace</strong>
            <span>Open the reader at {base}.</span>
          </Link>
        </div>
      </section>
    </main>
  );
}
