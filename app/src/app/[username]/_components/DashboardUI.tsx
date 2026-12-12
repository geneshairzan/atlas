import Link from "next/link";
import { roleAtLeast } from "@/lib/access";
import { workspaceUrl, workspaceSystemUrl } from "@/lib/markdown/links";
import type { DashboardWorkspace, PendingItem } from "@/lib/dashboard";
import { formatDateTime } from "@/lib/format";
import { ROLE_LABEL } from "@/lib/workspaces";

const wsBase = (p: Pick<PendingItem, "workspaceOwner" | "workspaceSlug">) => workspaceUrl(p.workspaceOwner, p.workspaceSlug);

export function Stat({ label, value, accent, text }: { label: string; value: React.ReactNode; accent?: boolean; text?: boolean }) {
  return (
    <div className={`dash-stat${accent ? " dash-stat--accent" : ""}${text ? " dash-stat--text" : ""}`}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

export function StatusPill({ status }: { status: string }) {
  const cls = status === "pending" ? "warn" : status === "applied" ? "ok" : "danger";
  const label = status === "changes_requested" ? "changes requested" : status;
  return <span className={`dash-pill dash-pill--${cls}`}>{label}</span>;
}

export function PendingTable({ items, showWorkspace = true }: { items: PendingItem[]; showWorkspace?: boolean }) {
  if (!items.length) {
    return <p className="dash-empty">Nothing waiting. Every changeset you can review has been decided.</p>;
  }
  return (
    <div className="dash-table-wrap">
      <table className="dash-table">
        <thead>
          <tr>
            {showWorkspace && <th className="dash-col-ws">Workspace</th>}
            <th>#</th>
            <th>Message</th>
            <th className="dash-col-author">Author</th>
            <th className="dash-col-created">Created</th>
            <th className="dash-col-action" />
          </tr>
        </thead>
        <tbody>
          {items.map((p) => (
            <tr key={p.id}>
              {showWorkspace && <td className="dash-col-ws"><span className="dash-ws">{p.workspaceName}</span></td>}
              <td className="dash-mono">#{p.number}</td>
              <td className="dash-ellipsis">{p.message.split("\n")[0]}</td>
              <td className="dash-mono dash-muted dash-col-author">{p.authorLabel}</td>
              <td className="dash-muted dash-col-created">{formatDateTime(p.createdAt)}</td>
              <td className="dash-right dash-col-action"><Link href={`${wsBase(p)}/review/${p.number}`}>Review →</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RecentFeed({ items }: { items: PendingItem[] }) {
  if (!items.length) {
    return <p className="dash-empty">No changesets yet. Connect an agent with a key to start writing.</p>;
  }
  return (
    <ul className="dash-feed">
      {items.map((p) => (
        <li key={p.id}>
          <Link href={wsBase(p)} className="dash-feed__row">
            <StatusPill status={p.status} />
            <span className="dash-feed__msg">{p.message.split("\n")[0]}</span>
            <span className="dash-feed__ws">{p.workspaceName} #{p.number}</span>
            <span className="dash-mono dash-muted">{p.authorLabel}</span>
            <span className="dash-muted dash-feed__time">{formatDateTime(p.createdAt)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function WorkspaceCard({ ws, href }: { ws: DashboardWorkspace; href: string }) {
  const canReview = roleAtLeast(ws.role, "reviewer");
  const base = workspaceUrl((ws as { owner?: string | null }).owner ?? null, ws.slug);
  return (
    <article className="dash-ws-card">
      <div className="dash-ws-card__top">
        <Link href={href} className="dash-ws-card__name">{ws.name}</Link>
        <span className={`dash-pill ${ws.visibility === "public" ? "dash-pill--ok" : ""}`}>{ws.visibility}</span>
      </div>
      <span className="dash-ws-card__slug">{base}</span>
      {ws.description && <p className="dash-ws-card__desc">{ws.description}</p>}
      <div className="dash-ws-card__meta">
        <span>{ROLE_LABEL[ws.role]}</span>
        <span>{ws.pages} pages</span>
        <span>{ws.changesets} changesets</span>
        {canReview && ws.pending > 0 && <span className="dash-pill dash-pill--warn">{ws.pending} pending</span>}
        {canReview && ws.rfcsWaiting > 0 && <span className="dash-pill dash-pill--warn">{ws.rfcsWaiting} RFC{ws.rfcsWaiting === 1 ? "" : "s"} waiting</span>}
      </div>
      <div className="dash-ws-card__foot">
        <span className="dash-muted">Updated {formatDateTime(ws.lastActivity)}</span>
        <div className="dash-ws-card__links">
          {canReview && ws.pending > 0 && <Link href={workspaceSystemUrl((ws as { owner?: string | null }).owner ?? null, ws.slug, "review")}>Review</Link>}
          {canReview && ws.rfcsWaiting > 0 && <Link href={workspaceSystemUrl((ws as { owner?: string | null }).owner ?? null, ws.slug, "rfcs")}>RFCs</Link>}
          <Link href={base}>View workspace →</Link>
        </div>
      </div>
    </article>
  );
}
