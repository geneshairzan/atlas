import { requireWorkspaceAccess } from "@/lib/access";
import { getWorkspaceTree } from "@/lib/tree";
import { ActionForm } from "@/app/admin/_components/ActionForm";
import { AdminShell } from "../settings/_components/AdminShell";
import { createGroupAction, deleteGroupAction, renameGroupAction } from "./actions";

export const metadata = { title: "Groups" };
export const dynamic = "force-dynamic";

export default async function GroupsPage({ params }: { params: Promise<{ username: string; workspace: string }> }) {
  const { username: owner, workspace: slug } = await params;
  const base = `/${owner}/${slug}`;
  const { workspace: ws, role } = await requireWorkspaceAccess(slug, { minRole: "admin", restPath: "groups" });
  const s = ws.slug;
  const tree = await getWorkspaceTree(ws.id);
  const rootCount = tree.root.pages.length + (tree.root.index ? 1 : 0);

  return (
    <AdminShell owner={owner} slug={s} name={ws.name} tab="groups" role={role}>
      <h1>Groups</h1>
      <p className="dn-hint">
        Groups are sections of the wiki. Page paths are <code>group/page</code> or <code>group/folder/page</code>; root pages have no group.
        Changes made here apply immediately and are recorded as changesets. Agents can also change groups through the API (subject to review).
      </p>

      <section className="dn-card dn-section">
        <h2>New group</h2>
        <ActionForm action={createGroupAction.bind(null, owner, s)} submitLabel="Create group" inline resetOnSuccess>
          <div className="dn-field" style={{ flex: 1, minWidth: "10rem" }}>
            <label htmlFor="g-name">Name</label>
            <input id="g-name" name="name" required className="dn-input" />
          </div>
          <div className="dn-field">
            <label htmlFor="g-slug">Slug <span className="dn-muted">(optional)</span></label>
            <input id="g-slug" name="group" placeholder="from name" className="dn-input" />
          </div>
          <div className="dn-field" style={{ flex: 2, minWidth: "12rem" }}>
            <label htmlFor="g-desc">Description</label>
            <input id="g-desc" name="description" className="dn-input" />
          </div>
        </ActionForm>
      </section>

      <section className="dn-section">
        <table className="dn-table">
          <thead><tr><th>Group</th><th>Slug</th><th>Pages</th><th>Edit</th><th /></tr></thead>
          <tbody>
            <tr>
              <td><strong>Workspace root</strong><div className="dn-hint">Default group. Always exists.</div></td>
              <td className="dn-muted">(none)</td>
              <td>{rootCount}</td>
              <td /><td />
            </tr>
            {tree.groups.map((g) => {
              const count = g.pages.length + (g.index ? 1 : 0);
              return (
                <tr key={g.id}>
                  <td><strong>{g.name}</strong>{g.description && <div className="dn-hint">{g.description}</div>}</td>
                  <td><code>{g.slug}</code></td>
                  <td>{count}</td>
                  <td>
                    <ActionForm action={renameGroupAction.bind(null, owner, s)} submitLabel="Save" submitClass="dn-btn dn-btn--sm" inline>
                      <input type="hidden" name="group" value={g.slug} />
                      <input name="name" defaultValue={g.name} required className="dn-input" aria-label="Name" style={{ width: "8rem" }} />
                      <input name="new_group" defaultValue={g.slug} className="dn-input" aria-label="Slug" style={{ width: "7rem" }} />
                      <input name="description" defaultValue={g.description} className="dn-input" aria-label="Description" style={{ width: "10rem" }} />
                    </ActionForm>
                  </td>
                  <td className="dn-row-actions">
                    {count === 0 ? (
                      <ActionForm action={deleteGroupAction.bind(null, owner, s)} submitLabel="Delete" submitClass="dn-btn dn-btn--sm dn-btn--danger" inline
                        confirm={`Delete group "${g.name}"?`}>
                        <input type="hidden" name="group" value={g.slug} />
                      </ActionForm>
                    ) : (
                      <span className="dn-hint">Move or delete its pages first</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
    </AdminShell>
  );
}
