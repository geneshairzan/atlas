import Link from "next/link";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getUserByUsername } from "@/lib/usernames";
import { getDashboard, type DashboardWorkspace } from "@/lib/dashboard";
import { findWorkspaceBySlug, roleAtLeast } from "@/lib/access";
import { ROLE_LABEL } from "@/lib/workspaces";
import { TopBar } from "@/app/admin/_components/TopBar";
import "@/styles/dashboard.css";

type Params = { username: string };

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { username } = await params;
  const profile = await getUserByUsername(username);
  return profile ? { title: `${profile.name} (@${profile.username})` } : { title: "Dashboard" };
}

const fmt = (d: Date | string | null) => {
  if (!d) return "—";
  // A raw SQL aggregate can arrive as an unparsed timestamp string; Intl.format
  // throws "Invalid time value" for those, so coerce and check first.
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(date) + " UTC";
};

export default async function UserDashboardPage({ params }: { params: Promise<Params> }) {
  const { username } = await params;
  const me = await getSessionUser();
  if (!me) redirect(`/login?next=${encodeURIComponent(`/${username}`)}`);

  const profile = await getUserByUsername(username);
  // Old workspace links lived at /<slug>; keep them working by sending them to /w/<slug>.
  if (!profile) {
    const legacy = await findWorkspaceBySlug(username);
    if (legacy.workspace) redirect(`/w/${legacy.workspace.slug}`);
    if (legacy.redirectTo) redirect(`/w/${legacy.redirectTo}`);
    notFound();
  }
  // A dashboard is private: its owner, or a platform admin, may open it.
  if (profile.id !== me.id && !me.isPlatformAdmin) notFound();

  const data = await getDashboard(profile.id);
  const initial = (profile.name || profile.email || profile.username || "?").slice(0, 1).toUpperCase();
  const canCreate = me.canCreateWorkspace;

  return (
    <>
      <TopBar />
      <main className="dash">
        <header className="dash-head">
          <span className="dash-avatar" aria-hidden="true">{initial}</span>
          <div className="dash-head__who">
            <h1>{profile.name}</h1>
            <span className="dash-handle">@{profile.username}</span>
            <span className="dash-sub">{profile.email}</span>
          </div>
          <div className="dash-actions">
            {canCreate && <Link href="/new" className="dash-btn dash-btn--primary">New workspace</Link>}
            <Link href="/account" className="dash-btn">Account &amp; keys</Link>
            {me.isPlatformAdmin && <Link href="/admin" className="dash-btn">Admin</Link>}
          </div>
        </header>

        <section className="dash-stats" aria-label="Summary">
          <Stat label="Workspaces" value={data.totals.workspaces} />
          <Stat label="Pending review" value={data.totals.pending} accent={data.totals.pending > 0} />
          <Stat label="Pages" value={data.totals.pages} />
          <Stat label="Changesets" value={data.totals.changesets} />
        </section>

        <section className="dash-section">
          <div className="dash-section__head">
            <h2>Pending review</h2>
            <span className="dash-hint">Changesets waiting for your decision, across every workspace you can review.</span>
          </div>
          {data.pending.length ? (
            <div className="dash-table-wrap">
              <table className="dash-table">
                <thead>
                  <tr><th>Workspace</th><th>#</th><th>Message</th><th>Author</th><th>Created</th><th /></tr>
                </thead>
                <tbody>
                  {data.pending.map((p) => (
                    <tr key={p.id}>
                      <td><span className="dash-ws">{p.workspaceName}</span></td>
                      <td className="dash-mono">#{p.number}</td>
                      <td className="dash-ellipsis">{p.message.split("\n")[0]}</td>
                      <td className="dash-mono dash-muted">{p.authorLabel}</td>
                      <td className="dash-muted">{fmt(p.createdAt)}</td>
                      <td className="dash-right"><Link href={`/w/${p.workspaceSlug}/_/review/${p.number}`}>Review →</Link></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="dash-empty">Nothing waiting. Every changeset you can review has been decided.</p>
          )}
        </section>

        <section className="dash-section">
          <div className="dash-section__head">
            <h2>Workspaces</h2>
            <span className="dash-hint">Every workspace you belong to, with what needs attention.</span>
          </div>
          {data.workspaces.length ? (
            <div className="dash-ws-grid">
              {data.workspaces.map((w) => <WorkspaceCard key={w.id} ws={w} />)}
            </div>
          ) : (
            <p className="dash-empty">
              You are not a member of a workspace yet.{canCreate ? <> <Link href="/new">Create one</Link>.</> : " Ask an owner to invite you."}
            </p>
          )}
        </section>

        <section className="dash-section">
          <div className="dash-section__head">
            <h2>Recent changesets</h2>
            <span className="dash-hint">The latest activity across your workspaces.</span>
          </div>
          {data.recent.length ? (
            <ul className="dash-feed">
              {data.recent.map((p) => (
                <li key={p.id}>
                  <Link href={`/w/${p.workspaceSlug}`} className="dash-feed__row">
                    <StatusPill status={p.status} />
                    <span className="dash-feed__msg">{p.message.split("\n")[0]}</span>
                    <span className="dash-feed__ws">{p.workspaceName} #{p.number}</span>
                    <span className="dash-mono dash-muted">{p.authorLabel}</span>
                    <span className="dash-muted dash-feed__time">{fmt(p.createdAt)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dash-empty">No changesets yet. Connect an agent with a key to start writing.</p>
          )}
        </section>

        <section className="dash-tip">
          <div>
            <h2>One key for all your workspaces</h2>
            <p>
              User-level API keys act with your membership everywhere you belong, so an agent can ingest into any workspace
              without a separate token per wiki. Create one in <Link href="/account">Account &amp; keys</Link>.
            </p>
          </div>
          <Link href="/account" className="dash-btn">Create a key</Link>
        </section>
      </main>
    </>
  );
}

function Stat({ label, value, accent }: { label: string; value: number; accent?: boolean }) {
  return (
    <div className={`dash-stat${accent ? " dash-stat--accent" : ""}`}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function StatusPill({ status }: { status: string }) {
  const cls = status === "pending" ? "warn" : status === "applied" ? "ok" : "danger";
  const label = status === "changes_requested" ? "changes requested" : status;
  return <span className={`dash-pill dash-pill--${cls}`}>{label}</span>;
}

function WorkspaceCard({ ws }: { ws: DashboardWorkspace }) {
  const canReview = roleAtLeast(ws.role, "reviewer");
  return (
    <article className="dash-ws-card">
      <div className="dash-ws-card__top">
        <Link href={`/w/${ws.slug}`} className="dash-ws-card__name">{ws.name}</Link>
        <span className={`dash-pill ${ws.visibility === "public" ? "dash-pill--ok" : ""}`}>{ws.visibility}</span>
      </div>
      <span className="dash-ws-card__slug">/w/{ws.slug}</span>
      {ws.description && <p className="dash-ws-card__desc">{ws.description}</p>}
      <div className="dash-ws-card__meta">
        <span>{ROLE_LABEL[ws.role]}</span>
        <span>{ws.pages} pages</span>
        <span>{ws.changesets} changesets</span>
        {canReview && ws.pending > 0 && <span className="dash-pill dash-pill--warn">{ws.pending} pending</span>}
      </div>
      <div className="dash-ws-card__foot">
        <span className="dash-muted">Updated {fmt(ws.lastActivity)}</span>
        <div className="dash-ws-card__links">
          {canReview && ws.pending > 0 && <Link href={`/w/${ws.slug}/_/review`}>Review</Link>}
          <Link href={`/w/${ws.slug}`}>Open →</Link>
        </div>
      </div>
    </article>
  );
}
