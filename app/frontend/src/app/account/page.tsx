import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, members, sessions, users, workspaces } from "@/db/schema";
import { currentSessionId, requireUser } from "@/lib/auth";
import { sentraConfig } from "@/lib/sentra";
import { ActionForm } from "../admin/_components/ActionForm";
import { TopBar } from "../admin/_components/TopBar";
import { createMcpOAuthClientAction, createUserTokenAction, revokeOtherSessionsAction, revokeSessionAction, revokeUserTokenAction, rotateMcpOAuthClientAction } from "./actions";

export const metadata = { title: "Account" };
export const dynamic = "force-dynamic";

const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "");

export default async function AccountPage() {
  const user = await requireUser("/account");
  const current = await currentSessionId();
  const [rows, wsRows, keys] = await Promise.all([
    db.select().from(sessions).where(and(eq(sessions.userId, user.id), gt(sessions.expiresAt, new Date()))).orderBy(desc(sessions.createdAt)),
    db.select({ id: workspaces.id, createdBy: workspaces.createdBy, name: workspaces.name, slug: workspaces.slug, role: members.role })
      .from(members).innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(eq(members.userId, user.id)).orderBy(workspaces.name),
    db.select().from(apiTokens)
      .where(and(eq(apiTokens.userId, user.id), isNull(apiTokens.workspaceId)))
      .orderBy(desc(apiTokens.createdAt)),
  ]);
  // Canonical owner for each workspace (creator username, else first member).
  const ws = await Promise.all(wsRows.map(async (w) => {
    let owner: string | null = null;
    if (w.createdBy) {
      const [u] = await db.select({ username: users.username }).from(users).where(eq(users.id, w.createdBy)).limit(1);
      if (u?.username) owner = u.username;
    }
    if (!owner) {
      const [m] = await db.select({ username: users.username }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.workspaceId, w.id)).limit(1);
      if (m?.username) owner = m.username;
    }
    return { ...w, owner };
  }));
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
              <tr><th>Dashboard</th><td>{user.username ? <a href={`/${user.username}`}>@{user.username}</a> : <span className="dn-muted">not set yet</span>}</td></tr>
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
              {ws.map((w) => <tr key={w.slug}><td><a href={w.owner ? `/${w.owner}/${w.slug}` : `/w/${w.slug}`}>{w.name}</a></td><td>{w.role}</td></tr>)}
              {!ws.length && <tr><td colSpan={2} className="dn-muted">Not a member of any workspace.</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="dn-section">
          <h2>API keys</h2>
          <p className="dn-hint">
            A user-level key works in every workspace you belong to, using your role there (admin or owner to write).
            Workspace-scoped keys still exist under each workspace&apos;s settings.
          </p>
          <div className="dn-card dn-section">
            <ActionForm action={createUserTokenAction} submitLabel="Create key" resetOnSuccess>
              <div className="dn-field">
                <label htmlFor="key-name">Name</label>
                <input id="key-name" name="name" required maxLength={60} placeholder="e.g. personal-agent" className="dn-input" />
              </div>
              <div className="dn-field">
                <label>Scopes</label>
                <div className="dn-radio-row">
                  <label className="dn-check"><input type="checkbox" name="scope_read" defaultChecked /> <span>read</span></label>
                  <label className="dn-check"><input type="checkbox" name="scope_write" defaultChecked /> <span>write (includes read)</span></label>
                </div>
              </div>
            </ActionForm>
          </div>
          <table className="dn-table">
            <thead><tr><th>Name</th><th>Key</th><th>Scopes</th><th>Workspaces</th><th>Last used</th><th>Status</th><th /></tr></thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td><code>{k.prefix}…</code></td>
                  <td>{k.scopes.join(", ")}</td>
                  <td>All you belong to</td>
                  <td>{fmt(k.lastUsedAt)}</td>
                  <td>{k.revokedAt ? <span className="dn-badge dn-badge--danger">Revoked</span> : <span className="dn-badge dn-badge--ok">Active</span>}</td>
                  <td className="dn-row-actions">
                    {!k.revokedAt && (
                      <ActionForm action={revokeUserTokenAction} submitLabel="Revoke" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline
                        confirm={`Revoke key "${k.name}"? Agents using it stop working immediately.`}>
                        <input type="hidden" name="id" value={k.id} />
                      </ActionForm>
                    )}
                  </td>
                </tr>
              ))}
              {!keys.length && <tr><td colSpan={7} className="dn-muted">No user-level keys yet.</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="dn-section">
          <h2>MCP connector</h2>
          <p className="dn-hint">
            Point an MCP-capable harness at ATLAS with one of your user-level keys above. The key carries your role in each workspace.
          </p>
          <table className="dn-table">
            <tbody>
              <tr><th>Endpoint</th><td><code>{(process.env.APP_URL ?? "").replace(/\/$/, "")}/mcp</code> <span className="dn-muted">(also /api/mcp and /api/v1/mcp)</span></td></tr>
              <tr><th>Transport</th><td>Streamable HTTP (JSON-RPC over POST)</td></tr>
              <tr><th>Auth header</th><td><code>Authorization: Bearer at_…</code></td></tr>
              <tr><th>Tools</th><td><code>list_workspaces</code>, <code>get_workspace</code>, <code>get_tree</code>, <code>get_page</code>, <code>search_pages</code>, <code>submit_changeset</code></td></tr>
            </tbody>
          </table>
        </section>

        <section className="dn-section">
          <h2>MCP OAuth clients</h2>
          <p className="dn-hint">
            OAuth client credentials for MCP connectors. Use HTTP Basic auth with <code>client_id:client_secret</code>, or pass the secret as a Bearer token.
          </p>
          <div className="dn-card dn-section">
            <ActionForm action={createMcpOAuthClientAction} submitLabel="Generate client" resetOnSuccess>
              <div className="dn-field">
                <label htmlFor="oauth-name">Name</label>
                <input id="oauth-name" name="name" maxLength={60} placeholder="e.g. claude-desktop" className="dn-input" />
              </div>
            </ActionForm>
          </div>
          <table className="dn-table">
            <thead><tr><th>Name</th><th>Client ID</th><th>Secret</th><th>Scopes</th><th>Last used</th><th>Status</th><th /></tr></thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td><code>{k.id}</code></td>
                  <td><code>{k.prefix}…</code></td>
                  <td>{k.scopes.join(", ")}</td>
                  <td>{fmt(k.lastUsedAt)}</td>
                  <td>{k.revokedAt ? <span className="dn-badge dn-badge--danger">Revoked</span> : <span className="dn-badge dn-badge--ok">Active</span>}</td>
                  <td className="dn-row-actions">
                    {!k.revokedAt && (
                      <>
                        <ActionForm action={rotateMcpOAuthClientAction} submitLabel="Rotate" submitClass="dn-btn dn-btn--sm" inline>
                          <input type="hidden" name="id" value={k.id} />
                        </ActionForm>
                        <ActionForm action={revokeUserTokenAction} submitLabel="Revoke" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline
                          confirm={`Revoke client "${k.name}"?`}>
                          <input type="hidden" name="id" value={k.id} />
                        </ActionForm>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {!keys.length && <tr><td colSpan={7} className="dn-muted">No clients yet.</td></tr>}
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
