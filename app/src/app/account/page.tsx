import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { members, sessions, workspaces } from "@/db/schema";
import { currentSessionId, requireUser } from "@/lib/auth";
import { sentraConfig } from "@/lib/sentra";
import { ActionForm } from "../admin/_components/ActionForm";
import { TopBar } from "../admin/_components/TopBar";
import { revokeOtherSessionsAction, revokeSessionAction } from "./actions";

export const metadata = { title: "Account" };
export const dynamic = "force-dynamic";

const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "");

export default async function AccountPage() {
  const user = await requireUser("/account");
  const current = await currentSessionId();
  const [rows, ws] = await Promise.all([
    db.select().from(sessions).where(and(eq(sessions.userId, user.id), gt(sessions.expiresAt, new Date()))).orderBy(desc(sessions.createdAt)),
    db.select({ name: workspaces.name, slug: workspaces.slug, role: members.role })
      .from(members).innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(eq(members.userId, user.id)).orderBy(workspaces.name),
  ]);
  const sentra = sentraConfig().url;
  return (
    <>
      <TopBar />
      <main className="dn-page-wide">
        <h1>Account</h1>
        <section className="dn-card dn-section">
          <h2>Profile</h2>
          <table className="dn-table">
            <tbody>
              <tr><th>Name</th><td>{user.name}</td></tr>
              <tr><th>Email</th><td>{user.email}{!user.emailVerified && <span className="dn-muted"> (unverified)</span>}</td></tr>
              <tr><th>SENTRA id</th><td><code>{user.sentraId}</code></td></tr>
              <tr><th>SENTRA roles</th><td>{user.sentraRoles.join(", ") || "none"}</td></tr>
              <tr><th>Can create workspaces</th><td>{user.canCreateWorkspace ? "Yes" : "No"}</td></tr>
            </tbody>
          </table>
          <p className="dn-hint">Name, email, password and Google sign-in are managed in SENTRA{sentra ? <> (<a href={sentra}>{sentra}</a>)</> : null}. Changes show here after your next sign-in.</p>
        </section>

        <section className="dn-section">
          <h2>Workspaces</h2>
          <table className="dn-table">
            <thead><tr><th>Workspace</th><th>Role</th></tr></thead>
            <tbody>
              {ws.map((w) => <tr key={w.slug}><td><a href={`/${w.slug}`}>{w.name}</a></td><td>{w.role}</td></tr>)}
              {!ws.length && <tr><td colSpan={2} className="dn-muted">Not a member of any workspace.</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="dn-section">
          <h2>Sessions</h2>
          <table className="dn-table">
            <thead><tr><th>Started</th><th>Last seen</th><th>Expires</th><th>IP</th><th>Device</th><th /></tr></thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td>{fmt(s.createdAt)}{s.id === current && <> <span className="dn-badge dn-badge--ok">this session</span></>}</td>
                  <td>{fmt(s.lastSeenAt)}</td>
                  <td>{fmt(s.expiresAt)}</td>
                  <td>{s.ip ?? ""}</td>
                  <td className="dn-muted" title={s.userAgent ?? ""}>{(s.userAgent ?? "").slice(0, 60)}</td>
                  <td className="dn-row-actions">
                    {s.id !== current && (
                      <ActionForm action={revokeSessionAction} submitLabel="Sign out" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline>
                        <input type="hidden" name="id" value={s.id} />
                      </ActionForm>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 1 && (
            <ActionForm action={revokeOtherSessionsAction} submitLabel="Sign out all other sessions" submitClass="dn-btn dn-btn--danger">
              {null}
            </ActionForm>
          )}
        </section>
      </main>
    </>
  );
}
