import { requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { appUrl } from "@/lib/invites";
import { ActionForm } from "@/app/admin/_components/ActionForm";
import { AdminShell } from "./_components/AdminShell";
import { getLivePage } from "@/lib/pages";
import { changeSlugAction, deleteWorkspaceAction, installSchemaPageAction, updateGeneralAction, updateReviewAction, updateVisibilityAction } from "./actions";

export const metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage({ params }: { params: Promise<{ username: string; workspace: string }> }) {
  const { username: owner, workspace: slug } = await params;
  const base = `/${owner}/${slug}`;
  const { workspace: ws, role } = await requireWorkspaceAccess(slug, { minRole: "admin", restPath: "settings" });
  const s = ws.slug;
  const schemaPage = await getLivePage(ws.id, "schema");
  return (
    <AdminShell owner={owner} slug={s} name={ws.name} tab="settings" role={role}>
      <h1>Settings</h1>

      <section className="dn-card dn-section">
        <h2>General</h2>
        <ActionForm action={updateGeneralAction.bind(null, owner, s)}>
          <div className="dn-field">
            <label htmlFor="name">Name</label>
            <input id="name" name="name" defaultValue={ws.name} required maxLength={80} className="dn-input" />
          </div>
          <div className="dn-field">
            <label htmlFor="description">Description</label>
            <textarea id="description" name="description" defaultValue={ws.description} maxLength={500} rows={2} className="dn-textarea" />
          </div>
        </ActionForm>
      </section>

      <section className="dn-card dn-section">
        <h2>Slug</h2>
        <p className="dn-hint">The old slug keeps redirecting to this workspace. Current URL: {appUrl()}/w/{s}</p>
        <ActionForm action={changeSlugAction.bind(null, owner, s)} submitLabel="Change slug" inline
          confirm="Change the workspace URL? Old links keep redirecting.">
          <div className="dn-field" style={{ flex: 1 }}>
            <label htmlFor="slug">Slug</label>
            <input id="slug" name="slug" defaultValue={s} required minLength={3} maxLength={40} className="dn-input" />
          </div>
        </ActionForm>
      </section>

      <section className="dn-card dn-section">
        <h2>Visibility</h2>
        <ActionForm action={updateVisibilityAction.bind(null, owner, s)}
          confirmWhen={ws.visibility === "private" ? { field: "visibility", value: "public", message: "Make this workspace public? Anyone with the link can read every page and linked attachment." } : undefined}>
          <div className="dn-radio-row" style={{ marginBottom: ".6rem" }}>
            <label className="dn-check"><input type="radio" name="visibility" value="private" defaultChecked={ws.visibility === "private"} />
              <span><strong>Private</strong><br /><span className="dn-hint">Only members can read.</span></span></label>
            <label className="dn-check"><input type="radio" name="visibility" value="public" defaultChecked={ws.visibility === "public"} />
              <span><strong>Public</strong><br /><span className="dn-hint">Anyone with the link can read.</span></span></label>
          </div>
          <label className="dn-check"><input type="checkbox" name="noindex" defaultChecked={ws.noindex} />
            <span>Ask search engines not to index this workspace (public only)</span></label>
        </ActionForm>
      </section>

      <section className="dn-card dn-section">
        <h2>Review</h2>
        <ActionForm action={updateReviewAction.bind(null, owner, s)}>
          <label className="dn-check"><input type="checkbox" name="requireReview" defaultChecked={ws.requireReview} />
            <span><strong>Require review for API writes</strong><br /><span className="dn-hint">Off: changesets apply immediately. On: they wait in the review queue. Pending changesets stay pending if you turn this off.</span></span></label>
          <label className="dn-check"><input type="checkbox" name="allowSelfApproval" defaultChecked={ws.allowSelfApproval} />
            <span><strong>Allow self-approval</strong><br /><span className="dn-hint">Let a reviewer approve changesets written with a token they created. Off by default.</span></span></label>
        </ActionForm>
      </section>

      <section className="dn-card dn-section">
        <h2>Schema page</h2>
        <p className="dn-hint">
          The <code>schema</code> page tells the agent how this workspace is written: groups, page types, ingest and lint rules.
          The agent reads it at the start of every session.
        </p>
        {schemaPage ? (
          <p className="dn-hint">
            Installed. <a href={`${base}/schema`}>Open the schema page</a>. Change it through a changeset.
          </p>
        ) : (
          <ActionForm action={installSchemaPageAction.bind(null, owner, s)} submitLabel="Install schema page" inline>
            <span className="dn-hint">Creates <code>schema</code> from the default template, filled with this workspace&apos;s name and description. Applied immediately and logged.</span>
          </ActionForm>
        )}
      </section>

      {roleAtLeast(role, "owner") && (
        <section className="dn-card dn-section dn-section--danger">
          <h2>Delete workspace</h2>
          <p className="dn-hint">Soft delete. The workspace disappears for everyone and can be restored by the platform within 30 days.</p>
          <ActionForm action={deleteWorkspaceAction.bind(null, owner, s)} submitLabel="Delete workspace" submitClass="dn-btn dn-btn--danger" inline
            confirm="Delete this workspace?">
            <div className="dn-field" style={{ flex: 1 }}>
              <label htmlFor="confirm">Type <code>{s}</code> to confirm</label>
              <input id="confirm" name="confirm" required className="dn-input" autoComplete="off" />
            </div>
          </ActionForm>
        </section>
      )}
    </AdminShell>
  );
}
