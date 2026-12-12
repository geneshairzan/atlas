import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { notFound } from "next/navigation";
import { db } from "@/db";
import { invites, members, users, workspaces } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { PERM_PLATFORM_ADMIN, PERM_WORKSPACE_CREATE, sentraAdminConfigured, sentraConfig } from "@/lib/sentra";
import { listDeletedWorkspaces } from "@/lib/workspace-lifecycle";
import { ActionForm } from "./_components/ActionForm";
import { TopBar } from "./_components/TopBar";
import { purgeWorkspaceAction, restoreWorkspaceAction, revokeInviteAction } from "./actions";

export const metadata = { title: "Platform admin" };
export const dynamic = "force-dynamic";

const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace("T", " ") : "");

export default async function AdminPage() {
  const me = await requireUser("/admin");
  if (!me.isPlatformAdmin) notFound();
  const now = new Date();
  const cfg = sentraConfig();
  const [inviteRowsRaw, userRows, deleted] = await Promise.all([
    db.select({ invite: invites, wsId: workspaces.id, wsCreatedBy: workspaces.createdBy, wsName: workspaces.name, wsSlug: workspaces.slug })
      .from(invites).innerJoin(workspaces, eq(workspaces.id, invites.workspaceId))
      .where(and(isNull(invites.usedAt), gt(invites.expiresAt, now)))
      .orderBy(desc(invites.createdAt)).limit(200),
    db.select().from(users).orderBy(desc(users.lastLoginAt)),
    listDeletedWorkspaces(),
  ]);
  const inviteRows = await Promise.all(inviteRowsRaw.map(async (r) => {
    let owner: string | null = null;
    if (r.wsCreatedBy) {
      const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, r.wsCreatedBy)).limit(1);
      if (u?.username) owner = u.username;
    }
    if (!owner) {
      const [m] = await db.select({ username: users.username }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.workspaceId, r.wsId)).limit(1);
      if (m?.username) owner = m.username;
    }
    return { ...r, wsOwner: owner };
  }));

  return (
    <>
      <TopBar />
      <main className="dn-page-wide">
        <h1>Platform admin</h1>

        <section className="dn-card dn-section">
          <h2>Sign-in (SENTRA)</h2>
          <table className="dn-table">
            <tbody>
              <tr><th>SENTRA URL</th><td>{cfg.url || <span className="dn-badge dn-badge--danger">not set</span>}</td></tr>
              <tr><th>Service (client_id)</th><td><code>{cfg.clientId}</code></td></tr>
              <tr><th>Redirect URI</th><td><code>{cfg.redirectUri}</code></td></tr>
              <tr><th>Admin API key</th><td>{sentraAdminConfigured() ? <span className="dn-badge dn-badge--ok">configured</span> : <span className="dn-badge dn-badge--warn">not set: member lookup by email is off</span>}</td></tr>
            </tbody>
          </table>
          <p className="dn-hint">
            Users, passwords, bans and Google sign-in are managed in SENTRA. In the <code>{cfg.clientId}</code> service,
            the permission <code>{PERM_WORKSPACE_CREATE}</code> lets a user create workspaces and <code>{PERM_PLATFORM_ADMIN}</code> opens this page.
            Changes apply at the user&apos;s next sign-in. Run <code>npm run sentra:setup</code> to register the service, roles and permissions.
          </p>
        </section>

        <section className="dn-section">
          <h2>Users</h2>
          <table className="dn-table">
            <thead><tr><th>Name</th><th>Email</th><th>SENTRA id</th><th>SENTRA roles</th><th>ATLAS</th><th>Last sign-in</th></tr></thead>
            <tbody>
              {userRows.map((u) => (
                <tr key={u.id}>
                  <td>{u.name}</td>
                  <td>{u.email}{u.emailVerified ? "" : <span className="dn-muted"> (unverified)</span>}</td>
                  <td><code>{u.sentraId}</code></td>
                  <td>{u.sentraRoles.join(", ") || <span className="dn-muted">none</span>}</td>
                  <td>
                    {u.isPlatformAdmin && <span className="dn-badge dn-badge--info">Platform admin</span>}{" "}
                    {u.canCreateWorkspace && <span className="dn-badge">Can create</span>}
                  </td>
                  <td>{u.lastLoginAt ? fmt(u.lastLoginAt) : <span className="dn-muted">never (added by email)</span>}</td>
                </tr>
              ))}
              {!userRows.length && <tr><td colSpan={6} className="dn-muted">No users yet.</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="dn-section">
          <h2>Pending invites</h2>
          <p className="dn-hint">Emails with no SENTRA account yet. Applied on their first sign-in with that verified email.</p>
          <table className="dn-table">
            <thead><tr><th>Email</th><th>Workspace</th><th>Role</th><th>Expires</th><th /></tr></thead>
            <tbody>
              {inviteRows.map(({ invite, wsName, wsSlug, wsOwner }) => (
                <tr key={invite.id}>
                  <td>{invite.email}</td>
                  <td><a href={wsOwner ? `/${wsOwner}/${wsSlug}` : `/w/${wsSlug}`}>{wsName}</a></td>
                  <td>{invite.role}</td>
                  <td>{fmt(invite.expiresAt)}</td>
                  <td className="dn-row-actions">
                    <ActionForm action={revokeInviteAction} submitLabel="Revoke" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline>
                      <input type="hidden" name="id" value={invite.id} />
                    </ActionForm>
                  </td>
                </tr>
              ))}
              {!inviteRows.length && <tr><td colSpan={5} className="dn-muted">None.</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="dn-section">
          <h2>Deleted workspaces</h2>
          <p className="dn-hint">Restorable for 30 days. After that, <code>npm run maintenance</code> purges them. Purge now deletes all pages, history and files for good.</p>
          <table className="dn-table">
            <thead><tr><th>Workspace</th><th>Deleted</th><th>Restore</th><th>Purge now</th></tr></thead>
            <tbody>
              {deleted.map((w) => (
                <tr key={w.id}>
                  <td>{w.name} <span className="dn-muted">/{w.slug}</span></td>
                  <td>{fmt(w.deletedAt)}</td>
                  <td>
                    <ActionForm action={restoreWorkspaceAction} submitLabel="Restore" submitClass="dn-btn dn-btn--sm" inline>
                      <input type="hidden" name="id" value={w.id} />
                    </ActionForm>
                  </td>
                  <td>
                    <ActionForm action={purgeWorkspaceAction} submitLabel="Purge" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline confirm="Permanently delete this workspace? This cannot be undone.">
                      <input type="hidden" name="id" value={w.id} />
                      <input type="hidden" name="slug" value={w.slug} />
                      <input name="confirm" className="dn-input" placeholder={`type ${w.slug}`} aria-label="Confirm slug" />
                    </ActionForm>
                  </td>
                </tr>
              ))}
              {!deleted.length && <tr><td colSpan={4} className="dn-muted">None.</td></tr>}
            </tbody>
          </table>
        </section>
      </main>
    </>
  );
}
