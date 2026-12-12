import Link from "next/link";
import type { Metadata } from "next";
import { appUrl } from "@/lib/invites";
import { projectPath } from "@/lib/reviews";
import { listProjectTokens, listReviewMembers, REVIEW_ROLES, requireReviewAccess } from "@/lib/review-projects";
import { formatUtc } from "@/components/review/labels";
import { ActionForm } from "@/app/admin/_components/ActionForm";
import { addMemberAction, changeMemberRoleAction, createTokenAction, removeMemberAction, revokeTokenAction, updateProjectAction } from "./actions";

export const metadata: Metadata = { title: "Review project settings" };
export const dynamic = "force-dynamic";

const ROLE_HINT = "Owner: settings, members, keys and decisions. Reviewer: decide and comment. Viewer: read only.";

/** Owner-only: name, self-approval, members and project keys. */
export default async function ReviewSettingsPage({ params }: { params: Promise<{ project: string }> }) {
  const { project: slug } = await params;
  const { project, user } = await requireReviewAccess(slug, "owner", "settings");
  const base = projectPath(slug);
  const [people, tokens] = await Promise.all([listReviewMembers(project.id), listProjectTokens(project.id)]);
  const roleSelect = (value?: string) => (
    <select name="role" defaultValue={value ?? "reviewer"} className="dn-input">
      {REVIEW_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
    </select>
  );

  return (
    <div className="dn-page-wide">
      <nav className="dn-hint dn-cs__crumbs">
        <Link href="/review">Review</Link> / <Link href={base}>{project.name}</Link> / Settings
      </nav>
      <h1>Settings</h1>

      <section className="dn-card dn-section">
        <h2>General</h2>
        <ActionForm action={updateProjectAction.bind(null, slug)}>
          <div className="dn-field">
            <label htmlFor="name">Name</label>
            <input id="name" name="name" required maxLength={100} defaultValue={project.name} className="dn-input" />
          </div>
          <label className="dn-check">
            <input type="checkbox" name="allow_self_approval" defaultChecked={project.allowSelfApproval} />
            <span>Allow a person to approve a revision they submitted through their own session</span>
          </label>
        </ActionForm>
      </section>

      <section className="dn-card dn-section">
        <h2>Members</h2>
        <p className="dn-hint">{ROLE_HINT} The person must have signed in to ATLAS once.</p>
        <ActionForm action={addMemberAction.bind(null, slug)} submitLabel="Add member" resetOnSuccess>
          <div className="dn-field">
            <label htmlFor="email">Email</label>
            <input id="email" name="email" type="email" required className="dn-input" />
          </div>
          <div className="dn-field">
            <label>Role</label>
            {roleSelect()}
          </div>
        </ActionForm>
        <table className="dn-table">
          <thead><tr><th>Member</th><th>Role</th><th /></tr></thead>
          <tbody>
            {people.map((m) => (
              <tr key={m.userId}>
                <td>{m.email}{m.userId === user.id && <span className="dn-hint"> (you)</span>}</td>
                <td>
                  <ActionForm action={changeMemberRoleAction.bind(null, slug)} submitLabel="Change" submitClass="dn-btn dn-btn--sm" inline>
                    <input type="hidden" name="user_id" value={m.userId} />
                    {roleSelect(m.role)}
                  </ActionForm>
                </td>
                <td className="dn-row-actions">
                  <ActionForm action={removeMemberAction.bind(null, slug)} submitLabel="Remove" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline confirm={`Remove ${m.email} from this project?`}>
                    <input type="hidden" name="user_id" value={m.userId} />
                  </ActionForm>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="dn-card dn-section">
        <h2>Project keys</h2>
        <p className="dn-hint">
          A project key reaches this review project only, at <code>{appUrl()}/api/v1/review/{slug}</code>. Keys can submit and read, never decide.
          User-level keys from your <a href="/account">account</a> also work for projects you belong to.
        </p>
        <ActionForm action={createTokenAction.bind(null, slug)} submitLabel="Create key" resetOnSuccess>
          <div className="dn-field">
            <label htmlFor="tname">Name</label>
            <input id="tname" name="name" required maxLength={60} placeholder="e.g. planning-agent" className="dn-input" />
          </div>
          <div className="dn-radio-row">
            <label className="dn-check"><input type="checkbox" name="scope_read" defaultChecked /> <span>read</span></label>
            <label className="dn-check"><input type="checkbox" name="scope_write" defaultChecked /> <span>write (includes read)</span></label>
          </div>
        </ActionForm>
        <table className="dn-table">
          <thead><tr><th>Name</th><th>Key</th><th>Scopes</th><th>Last used</th><th>Status</th><th /></tr></thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.id}>
                <td>{t.name}</td>
                <td><code>{t.prefix}…</code></td>
                <td>{t.scopes.join(", ")}</td>
                <td>{t.lastUsedAt ? formatUtc(t.lastUsedAt) : "Never"}</td>
                <td>{t.revokedAt ? <span className="dn-badge dn-badge--danger">Revoked</span> : <span className="dn-badge dn-badge--ok">Active</span>}</td>
                <td className="dn-row-actions">
                  {!t.revokedAt && (
                    <ActionForm action={revokeTokenAction.bind(null, slug)} submitLabel="Revoke" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline confirm={`Revoke key "${t.name}"? Agents using it stop working immediately.`}>
                      <input type="hidden" name="id" value={t.id} />
                    </ActionForm>
                  )}
                </td>
              </tr>
            ))}
            {!tokens.length && <tr><td colSpan={6} className="dn-muted">No project keys yet.</td></tr>}
          </tbody>
        </table>
      </section>
    </div>
  );
}
