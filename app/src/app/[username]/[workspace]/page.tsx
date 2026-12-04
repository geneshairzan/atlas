import Link from "next/link";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getUserByUsername } from "@/lib/usernames";
import { getWorkspaceDetail } from "@/lib/dashboard";
import { findWorkspaceBySlug, getRole, roleAtLeast } from "@/lib/access";
import { formatDateTime } from "@/lib/format";
import { ROLE_LABEL } from "@/lib/workspaces";
import { TopBar } from "@/app/admin/_components/TopBar";
import { PendingTable, RecentFeed, Stat } from "../_components/DashboardUI";
import "@/styles/dashboard.css";

type Params = { username: string; workspace: string };

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Workspace" };

export default async function WorkspaceDashboardPage({ params }: { params: Promise<Params> }) {
  const { username, workspace } = await params;
  const me = await getSessionUser();
  if (!me) redirect(`/login?next=${encodeURIComponent(`/${username}/${workspace}`)}`);

  const profile = await getUserByUsername(username);
  if (!profile) notFound();
  // A dashboard is private: its owner, or a platform admin, may open it.
  if (profile.id !== me.id && !me.isPlatformAdmin) notFound();

  const detail = await getWorkspaceDetail(profile.id, workspace);
  if (!detail) {
    // Keep old workspace slugs working inside the dashboard too.
    const legacy = await findWorkspaceBySlug(workspace);
    if (legacy.workspace) redirect(`/${profile.username}/${legacy.workspace.slug}`);
    if (legacy.redirectTo) redirect(`/${profile.username}/${legacy.redirectTo}`);
    notFound();
  }

  const { workspace: ws, role, pages, changesets, pendingCount, lastActivity, pending, recent } = detail;
  // Actions follow the viewer, not the dashboard owner (a platform admin may be looking at someone else).
  const viewerRole = profile.id === me.id ? role : await getRole(ws.id, me.id);
  const canReview = roleAtLeast(viewerRole, "reviewer");
  const canAdmin = roleAtLeast(viewerRole, "admin");
  const initial = (ws.name || ws.slug).slice(0, 1).toUpperCase();

  return (
    <>
      <TopBar />
      <main className="dash">
        <nav className="dash-crumbs" aria-label="Breadcrumb">
          <Link href={`/${profile.username}`}>← Workspaces</Link>
        </nav>

        <header className="dash-wshead">
          <span className="dash-wshead__avatar" aria-hidden="true">{initial}</span>
          <div className="dash-wshead__who">
            <h1>{ws.name}</h1>
            <div className="dash-wshead__meta">
              <span className="dash-ws-card__slug">/w/{ws.slug}</span>
              <span className={`dash-pill ${ws.visibility === "public" ? "dash-pill--ok" : ""}`}>{ws.visibility}</span>
              <span className="dash-pill">{ROLE_LABEL[role]}</span>
            </div>
            {ws.description && <p className="dash-wshead__desc">{ws.description}</p>}
          </div>
          <div className="dash-wshead__actions">
            <Link href={`/w/${ws.slug}`} className="dash-btn dash-btn--primary">View workspace →</Link>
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
              {pendingCount > 0 && <Link href={`/w/${ws.slug}/_/review`} className="dash-section__link">Review queue →</Link>}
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
              <Link href={`/w/${ws.slug}/_/review`} className="dash-linkcard">
                <strong>Review queue</strong>
                <span>Approve, request changes or reject pending changesets.</span>
              </Link>
            )}
            {canReview && (
              <Link href={`/w/${ws.slug}/_/audit`} className="dash-linkcard">
                <strong>Audit log</strong>
                <span>Every change in this workspace, with who made it and when.</span>
              </Link>
            )}
            {canAdmin && (
              <Link href={`/w/${ws.slug}/_/settings`} className="dash-linkcard">
                <strong>General settings</strong>
                <span>Name, slug, visibility and review rules.</span>
              </Link>
            )}
            {canAdmin && (
              <Link href={`/w/${ws.slug}/_/members`} className="dash-linkcard">
                <strong>Members &amp; invites</strong>
                <span>Roles and pending invitations.</span>
              </Link>
            )}
            {canAdmin && (
              <Link href={`/w/${ws.slug}/_/tokens`} className="dash-linkcard">
                <strong>API tokens</strong>
                <span>Keys agents use to write into this workspace.</span>
              </Link>
            )}
            <Link href={`/w/${ws.slug}`} className="dash-linkcard">
              <strong>View workspace</strong>
              <span>Open the reader at /w/{ws.slug}.</span>
            </Link>
          </div>
        </section>
      </main>
    </>
  );
}
