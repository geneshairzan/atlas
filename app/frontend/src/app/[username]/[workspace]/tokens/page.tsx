import { asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, groups, users } from "@/db/schema";
import { requireWorkspaceAccess } from "@/lib/access";
import { appUrl } from "@/lib/invites";
import { ActionForm } from "@/app/admin/_components/ActionForm";
import { AdminShell } from "../settings/_components/AdminShell";
import { createTokenAction, revokeTokenAction } from "./actions";

export const metadata = { title: "API tokens" };
export const dynamic = "force-dynamic";

const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace("T", " ") : "Never");

export default async function TokensPage({ params }: { params: Promise<{ username: string; workspace: string }> }) {
  const { username: owner, workspace: slug } = await params;
  const base = `/${owner}/${slug}`;
  const { workspace: ws, role } = await requireWorkspaceAccess(slug, { minRole: "admin", restPath: "tokens" });
  const s = ws.slug;
  const [rows, gs] = await Promise.all([
    db.select({ t: apiTokens, by: users.email }).from(apiTokens).innerJoin(users, eq(users.id, apiTokens.createdBy))
      .where(eq(apiTokens.workspaceId, ws.id)).orderBy(desc(apiTokens.createdAt)),
    db.select({ slug: groups.slug, name: groups.name }).from(groups).where(eq(groups.workspaceId, ws.id)).orderBy(asc(groups.name)),
  ]);

  return (
    <AdminShell owner={owner} slug={s} name={ws.name} tab="tokens" role={role}>
      <h1>Workspace API keys</h1>
      <p className="dn-hint">
        Agents write to this workspace only through the API: <code>{appUrl()}/api/v1/w/{s}</code>. A key here is bound to this workspace; user-level keys that reach every workspace you belong to live in your <a href="/account">account</a>.
        {ws.requireReview ? " Review is on: token writes wait for approval." : " Review is off: token writes apply immediately."}
      </p>

      <section className="dn-card dn-section">
        <h2>Create workspace key</h2>
        <ActionForm action={createTokenAction.bind(null, owner, s)} submitLabel="Create key" resetOnSuccess>
          <div className="dn-field">
            <label htmlFor="name">Name</label>
            <input id="name" name="name" required maxLength={60} placeholder="e.g. research-agent" className="dn-input" />
          </div>
          <div className="dn-field">
            <label>Scopes</label>
            <div className="dn-radio-row">
              <label className="dn-check"><input type="checkbox" name="scope_read" defaultChecked /> <span>read</span></label>
              <label className="dn-check"><input type="checkbox" name="scope_write" defaultChecked /> <span>write (includes read)</span></label>
            </div>
          </div>
          <div className="dn-field">
            <label className="dn-check"><input type="checkbox" name="restrict" /> <span><strong>Restrict to groups</strong></span></label>
            <div className="dn-radio-row">
              <label className="dn-check"><input type="checkbox" name="groups" value="" /> <span>Workspace root</span></label>
              {gs.map((g) => (
                <label key={g.slug} className="dn-check"><input type="checkbox" name="groups" value={g.slug} /> <span>{g.name}</span></label>
              ))}
            </div>
          </div>
        </ActionForm>
      </section>

      <section className="dn-section">
        <table className="dn-table">
          <thead><tr><th>Name</th><th>Token</th><th>Scopes</th><th>Groups</th><th>Created by</th><th>Last used</th><th>Status</th><th /></tr></thead>
          <tbody>
            {rows.map(({ t, by }) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td><code>{t.prefix}…</code></td>
                <td>{t.scopes.join(", ")}</td>
                <td>{t.groupScope ? t.groupScope.map((g) => g || "root").join(", ") : "All"}</td>
                <td>{by}</td>
                <td>{fmt(t.lastUsedAt)}</td>
                <td>{t.revokedAt ? <span className="dn-badge dn-badge--danger">Revoked</span> : <span className="dn-badge dn-badge--ok">Active</span>}</td>
                <td className="dn-row-actions">
                  {!t.revokedAt && (
                    <ActionForm action={revokeTokenAction.bind(null, owner, s)} submitLabel="Revoke" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline
                      confirm={`Revoke token "${t.name}"? Agents using it stop working immediately.`}>
                      <input type="hidden" name="id" value={t.id} />
                    </ActionForm>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={8} className="dn-muted">No workspace keys yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </AdminShell>
  );
}
