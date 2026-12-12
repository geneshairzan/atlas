import Link from "next/link";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getUserByUsername } from "@/lib/usernames";
import { getDashboard } from "@/lib/dashboard";
import { findWorkspaceBySlug } from "@/lib/access";
import { getWorkspaceOwnerUsername } from "@/lib/workspace-owner";
import { TopBar } from "@/app/admin/_components/TopBar";
import { Stat, WorkspaceCard } from "./_components/DashboardUI";
import "@/styles/dashboard.css";

type Params = { username: string };

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { username } = await params;
  const profile = await getUserByUsername(username);
  return profile ? { title: `${profile.name} (@${profile.username})` } : { title: "Workspaces" };
}

export default async function UserDashboardPage({ params }: { params: Promise<Params> }) {
  const { username } = await params;
  const me = await getSessionUser();
  if (!me) redirect(`/login?next=${encodeURIComponent(`/${username}`)}`);

  const profile = await getUserByUsername(username);
  // Old workspace links lived at /<slug>; keep them working by sending them to the canonical /{owner}/{slug}.
  if (!profile) {
    const legacy = await findWorkspaceBySlug(username);
    if (legacy.workspace) {
      const owner = await getWorkspaceOwnerUsername(legacy.workspace);
      redirect(owner ? `/${owner}/${legacy.workspace.slug}` : `/w/${legacy.workspace.slug}`);
    }
    if (legacy.redirectTo) {
      const r = await findWorkspaceBySlug(legacy.redirectTo);
      if (r.workspace) {
        const owner = await getWorkspaceOwnerUsername(r.workspace);
        redirect(owner ? `/${owner}/${r.workspace.slug}` : `/w/${r.workspace.slug}`);
      }
      redirect(`/w/${legacy.redirectTo}`);
    }
    notFound();
  }
  // A dashboard is private: its owner, or a platform admin, may open it.
  if (profile.id !== me.id && !me.isPlatformAdmin) notFound();

  const data = await getDashboard(profile.id);
  const isSelf = profile.id === me.id;
  const canCreate = isSelf && me.canCreateWorkspace;

  return (
    <>
      <TopBar />
      <main className="dash">
        <header className="dash-pagehead">
          <div>
            <h1>Workspaces</h1>
            <span className="dash-pagehead__sub">
              {isSelf ? "Everything you belong to, with what needs attention." : `@${profile.username} · ${profile.email}`}
            </span>
          </div>
          {isSelf && <Link href="/review" className="dash-btn">Review</Link>}
          {canCreate && <Link href="/new" className="dash-btn dash-btn--primary">+ Workspace</Link>}
        </header>

        <section className="dash-stats" aria-label="Summary">
          <Stat label="Workspaces" value={data.totals.workspaces} />
          <Stat label="Pending review" value={data.totals.pending} accent={data.totals.pending > 0} />
          <Stat label="RFCs waiting" value={data.totals.rfcsWaiting} accent={data.totals.rfcsWaiting > 0} />
          <Stat label="Pages" value={data.totals.pages} />
          <Stat label="Changesets" value={data.totals.changesets} />
        </section>

        {data.workspaces.length ? (
          <div className="dash-ws-grid">
            {data.workspaces.map((w) => (
              <WorkspaceCard key={w.id} ws={w} href={w.owner ? `/${w.owner}/${w.slug}` : `/w/${w.slug}`} />
            ))}
          </div>
        ) : (
          <p className="dash-empty">
            {isSelf ? "You are not a member of a workspace yet." : "This account is not a member of a workspace yet."}
            {canCreate ? <> <Link href="/new">Create one</Link>.</> : isSelf ? " Ask an owner to invite you." : null}
          </p>
        )}
      </main>
    </>
  );
}
