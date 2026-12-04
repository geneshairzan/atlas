import Link from "next/link";
import { getSessionUser } from "@/lib/auth";
import { listMyWorkspaces, listPublicWorkspaces, ROLE_LABEL } from "@/lib/workspaces";
import type { Workspace } from "@/db/schema";
import { TopBar } from "./admin/_components/TopBar";
import "@/styles/landing.css";

export const dynamic = "force-dynamic";

const STEPS = [
  { title: "Agent writes", text: "An LLM agent reads your sources and writes Markdown pages through the dnotes API." },
  { title: "Changeset", text: "Each write is one atomic changeset. With review on, it waits as a git-style diff." },
  { title: "Published", text: "Approved pages go live as a wiki at /[workspace], with search and navigation." },
  { title: "Audited", text: "Every change is recorded in an append-only audit log." },
];

const FEATURES = [
  { title: "Workspaces", text: "Private or public. Each has its own URL slug and members with roles." },
  { title: "API-only input", text: "Workspace tokens, atomic changesets, and a 409 on stale edits so nothing is overwritten." },
  { title: "Review toggle", text: "Turn review on or off per workspace. Approve, reject or request changes on a diff." },
  { title: "Groups", text: "Pages live at the workspace root or in custom sections." },
  { title: "Attachments", text: "Images, PDF and Office files are stored as is and linked from pages." },
  { title: "Audit log", text: "Append-only history of every change, with CSV and JSON export." },
];

function WsCard({ ws, badge }: { ws: Workspace; badge?: string }) {
  return (
    <Link href={`/${ws.slug}`} className="dn-card dn-ws-card">
      <div className="dn-ws-card__name">{ws.name}</div>
      <div className="dn-ws-card__meta">
        <span className="dn-badge">/{ws.slug}</span>
        <span className={`dn-badge ${ws.visibility === "public" ? "dn-badge--info" : ""}`}>{ws.visibility === "public" ? "Public" : "Private"}</span>
        {badge && <span className="dn-badge dn-badge--ok">{badge}</span>}
      </div>
      {ws.description && <div className="dn-ws-card__desc">{ws.description}</div>}
    </Link>
  );
}

export default async function Home() {
  const user = await getSessionUser();
  const [mine, pub] = await Promise.all([user ? listMyWorkspaces(user.id) : Promise.resolve([]), listPublicWorkspaces()]);
  const mineIds = new Set(mine.map((w) => w.id));
  const otherPublic = pub.filter((w) => !mineIds.has(w.id));

  return (
    <>
      <TopBar />
      <section className="dn-hero">
        <div className="dn-hero__inner">
          <h1 className="dn-hero__title">dnotes</h1>
          <p className="dn-hero__pitch">
            Team knowledge wikis written by LLM agents through an API, reviewed like code, read like a docs site.
          </p>
          <div className="dn-hero__actions">
            {user ? (
              <>
                {user.canCreateWorkspace && <Link href="/new" className="dn-btn dn-hero__btn dn-hero__btn--primary">New workspace</Link>}
                <a href="#workspaces" className="dn-btn dn-hero__btn">Your workspaces</a>
              </>
            ) : (
              <>
                <Link href="/login" className="dn-btn dn-hero__btn dn-hero__btn--primary">Sign in</Link>
                <a href="#workspaces" className="dn-btn dn-hero__btn">Browse public workspaces</a>
              </>
            )}
          </div>
          <p className="dn-hero__note">Sign-in uses SENTRA single sign-on.</p>
        </div>
      </section>

      <main className="dn-page-wide dn-landing">
        <h2>How it works</h2>
        <ol className="dn-steps">
          {STEPS.map((s, i) => (
            <li key={s.title} className="dn-step">
              <span className="dn-step__num">{i + 1}</span>
              <div>
                <strong>{s.title}</strong>
                <p>{s.text}</p>
              </div>
            </li>
          ))}
        </ol>

        <h2>Features</h2>
        <div className="dn-features">
          {FEATURES.map((f) => (
            <div key={f.title} className="dn-card dn-feature">
              <strong>{f.title}</strong>
              <p>{f.text}</p>
            </div>
          ))}
        </div>

        <h2>Connect an agent</h2>
        <ul className="dn-connect">
          <li>Install the dnotes skill from <code>app/skills/dnotes</code>.</li>
          <li>Create an API token in the workspace settings.</li>
          <li>Set <code>DNOTES_URL</code>, <code>DNOTES_TOKEN</code> and <code>DNOTES_WORKSPACE</code>.</li>
        </ul>
        <pre className="dn-code">
          <code>{`dn info                                # workspace, review on/off
dn upload report.pdf                   # attachment, returns att:<id>
dn new-changeset -m "ingest | Report" --submit stage/`}</code>
        </pre>

        <div id="workspaces" className="dn-landing__ws">
          {user && (
            <>
              <h2>Your workspaces</h2>
              {mine.length ? (
                <div className="dn-ws-grid">{mine.map((w) => <WsCard key={w.id} ws={w} badge={ROLE_LABEL[w.role]} />)}</div>
              ) : (
                <p className="dn-muted">
                  You are not a member of any workspace yet.
                  {user.canCreateWorkspace && <> <Link href="/new">Create one</Link>.</>}
                </p>
              )}
            </>
          )}
          <h2>Public workspaces</h2>
          {otherPublic.length ? (
            <div className="dn-ws-grid">{otherPublic.map((w) => <WsCard key={w.id} ws={w} />)}</div>
          ) : (
            <p className="dn-muted">{user ? "No other public workspaces." : "No public workspaces yet."}</p>
          )}
        </div>
      </main>
    </>
  );
}
