import Link from "next/link";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { appUrl } from "@/lib/invites";
import { projectPath } from "@/lib/reviews";
import { listUserProjects } from "@/lib/review-projects";
import { ActionForm } from "@/app/admin/_components/ActionForm";
import { createProjectAction } from "./actions";

export const metadata: Metadata = { title: "Review" };
export const dynamic = "force-dynamic";

/** ATLAS Review home: the caller's review projects and a form to create one. No document workspace needed. */
export default async function ReviewHomePage() {
  const user = await requireUser("/review");
  const rows = await listUserProjects(user.id);
  return (
    <div className="dn-page-wide">
      <h1>Review</h1>
      <p className="dn-hint">
        Agents submit tasks, plans and RFCs as Markdown to <code>{appUrl()}/api/v1/review/&lt;project&gt;/items</code>. Members approve, reject or request changes here.
        Each workspace has its own review project, open to its members. Standalone projects here are for work not tied to a workspace; they are private to their members.
      </p>
      {rows.length === 0 ? (
        <div className="dn-card dn-hint">You are not a member of any review project yet.</div>
      ) : (
        <table className="dn-table">
          <thead>
            <tr><th>Project</th><th>Slug</th><th>Your role</th><th>Waiting</th></tr>
          </thead>
          <tbody>
            {rows.map(({ project: p, role, waiting }) => (
              <tr key={p.id}>
                <td><Link href={projectPath(p.slug)}>{p.name}</Link></td>
                <td><code>{p.slug}</code></td>
                <td>{role}</td>
                <td>{waiting > 0 ? <span className="dn-badge dn-badge--warn">{waiting}</span> : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <section className="dn-card dn-section">
        <h2>New review project</h2>
        <ActionForm action={createProjectAction} submitLabel="Create project">
          <div className="dn-field">
            <label htmlFor="name">Name</label>
            <input id="name" name="name" required maxLength={100} className="dn-input" placeholder="e.g. Platform RFCs" />
          </div>
          <div className="dn-field">
            <label htmlFor="slug">Slug</label>
            <input id="slug" name="slug" required minLength={3} maxLength={40} pattern="[a-z0-9](?:[a-z0-9-]*[a-z0-9])?" className="dn-input" placeholder="e.g. platform" />
          </div>
        </ActionForm>
      </section>
    </div>
  );
}
