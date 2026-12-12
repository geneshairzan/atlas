import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { invites, members, users } from "@/db/schema";
import { requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { ASSIGNABLE_ROLES, ROLE_LABEL } from "@/lib/workspaces";
import { ActionForm } from "@/app/admin/_components/ActionForm";
import { AdminShell } from "../settings/_components/AdminShell";
import { changeRoleAction, inviteMemberAction, removeMemberAction, revokeMemberInviteAction, transferOwnershipAction } from "./actions";

export const metadata = { title: "Members" };
export const dynamic = "force-dynamic";

const fmt = (d: Date) => d.toISOString().slice(0, 10);

export default async function MembersPage({ params }: { params: Promise<{ username: string; workspace: string }> }) {
  const { username: owner, workspace: slug } = await params;
  const base = `/${owner}/${slug}`;
  const { workspace: ws, user, role } = await requireWorkspaceAccess(slug, { minRole: "admin", restPath: "members" });
  const s = ws.slug;
  const isOwner = roleAtLeast(role, "owner");
  const [rows, openInvites] = await Promise.all([
    db.select({ userId: members.userId, role: members.role, since: members.createdAt, name: users.name, email: users.email })
      .from(members).innerJoin(users, eq(users.id, members.userId))
      .where(eq(members.workspaceId, ws.id)).orderBy(asc(users.name)),
    db.select().from(invites)
      .where(and(eq(invites.workspaceId, ws.id), isNull(invites.usedAt), gt(invites.expiresAt, new Date())))
      .orderBy(asc(invites.createdAt)),
  ]);

  return (
    <AdminShell owner={owner} slug={s} name={ws.name} tab="members" role={role}>
      <h1>Members</h1>

      <section className="dn-card dn-section">
        <h2>Add a member</h2>
        <p className="dn-hint">Enter the email of their SENTRA account. Found in SENTRA: added now. Not found: an invite is saved and applied when they first sign in with that verified email.</p>
        <ActionForm action={inviteMemberAction.bind(null, owner, s)} submitLabel="Add member" inline resetOnSuccess>
          <div className="dn-field" style={{ flex: 1, minWidth: "12rem" }}>
            <label htmlFor="email">Email</label>
            <input id="email" name="email" type="email" required className="dn-input" />
          </div>
          <div className="dn-field">
            <label htmlFor="role">Role</label>
            <select id="role" name="role" className="dn-select" defaultValue="viewer">
              {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </div>
        </ActionForm>
      </section>

      <section className="dn-section">
        <table className="dn-table">
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Since</th><th>Actions</th></tr></thead>
          <tbody>
            {rows.map((m) => {
              const me = m.userId === user!.id;
              const editable = !me && m.role !== "owner" && (m.role !== "admin" || isOwner);
              return (
                <tr key={m.userId}>
                  <td>{m.name}{me && <span className="dn-muted"> (you)</span>}</td>
                  <td>{m.email}</td>
                  <td><span className={`dn-badge ${m.role === "owner" ? "dn-badge--info" : ""}`}>{ROLE_LABEL[m.role]}</span></td>
                  <td>{fmt(m.since)}</td>
                  <td className="dn-row-actions">
                    {editable && (
                      <ActionForm action={changeRoleAction.bind(null, owner, s)} submitLabel="Set role" submitClass="dn-btn dn-btn--sm" inline>
                        <input type="hidden" name="userId" value={m.userId} />
                        <select name="role" defaultValue={m.role} className="dn-select" aria-label={`Role for ${m.email}`}>
                          {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                        </select>
                      </ActionForm>
                    )}
                    {(editable || (me && m.role !== "owner")) && (
                      <ActionForm action={removeMemberAction.bind(null, owner, s)} submitLabel={me ? "Leave" : "Remove"} submitClass="dn-btn dn-btn--sm dn-btn--danger" inline
                        confirm={me ? "Leave this workspace?" : `Remove ${m.email} from this workspace?`}>
                        <input type="hidden" name="userId" value={m.userId} />
                      </ActionForm>
                    )}
                    {isOwner && !me && (
                      <ActionForm action={transferOwnershipAction.bind(null, owner, s)} submitLabel="Make owner" submitClass="dn-btn dn-btn--sm" inline
                        confirm={`Transfer ownership to ${m.email}? You become an admin.`}>
                        <input type="hidden" name="userId" value={m.userId} />
                      </ActionForm>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="dn-section">
        <h2>Pending invites</h2>
        <table className="dn-table">
          <thead><tr><th>Email</th><th>Role</th><th>Expires</th><th /></tr></thead>
          <tbody>
            {openInvites.map((i) => (
              <tr key={i.id}>
                <td>{i.email}</td>
                <td>{i.role ? ROLE_LABEL[i.role] : ""}</td>
                <td>{fmt(i.expiresAt)}</td>
                <td className="dn-row-actions">
                  <ActionForm action={revokeMemberInviteAction.bind(null, owner, s)} submitLabel="Revoke" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline>
                    <input type="hidden" name="id" value={i.id} />
                  </ActionForm>
                </td>
              </tr>
            ))}
            {!openInvites.length && <tr><td colSpan={4} className="dn-muted">No open invites.</td></tr>}
          </tbody>
        </table>
      </section>
    </AdminShell>
  );
}
