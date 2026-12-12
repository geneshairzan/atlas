import Link from "next/link";
import type { Metadata } from "next";
import { and, asc, count, eq } from "drizzle-orm";
import { db } from "@/db";
import { groups, reviewDocuments, reviewProjects } from "@/db/schema";
import { requireWorkspaceAccess } from "@/lib/access";
import { listQueue, queueCounts } from "@/components/review/data";
import { QUEUE_TABS, STATUS_BADGE, STATUS_LABEL, formatUtc } from "@/components/review/labels";
import "@/styles/diff.css";

export const metadata: Metadata = { title: "Review" };

type Params = { username: string; workspace: string };
type Search = { tab?: string; group?: string; page?: string };

export default async function ReviewQueuePage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  const { username: owner, workspace: slug } = await params;
  const base = `/${owner}/${slug}`;
  const sp = await searchParams;
  const { workspace: ws } = await requireWorkspaceAccess(slug, { minRole: "reviewer", restPath: "review" });

  const tab = QUEUE_TABS.find((t) => t.key === sp.tab) ?? QUEUE_TABS[0];
  // group: undefined/"all" = all; "_root" = root pages; otherwise group slug
  const groupParam = sp.group && sp.group !== "all" ? sp.group : null;
  const group = groupParam === "_root" ? "" : groupParam;
  const page = Math.max(1, Number(sp.page) || 1);
  const pageSize = 30;

  const [counts, { rows, total }, groupList, [linked]] = await Promise.all([
    queueCounts(ws.id, group),
    listQueue(ws.id, tab.status, group, page, pageSize),
    db.select({ slug: groups.slug, name: groups.name }).from(groups).where(eq(groups.workspaceId, ws.id)).orderBy(asc(groups.position), asc(groups.name)),
    // Tasks, plans and RFCs: the review project linked to this workspace (created on the first agent submit).
    db
      .select({ slug: reviewProjects.slug, waiting: count(reviewDocuments.id) })
      .from(reviewProjects)
      .leftJoin(reviewDocuments, and(eq(reviewDocuments.projectId, reviewProjects.id), eq(reviewDocuments.status, "submitted")))
      .where(eq(reviewProjects.workspaceId, ws.id))
      .groupBy(reviewProjects.slug),
  ]);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const qs = (over: Partial<Search>) => {
    const p = new URLSearchParams();
    const merged = { tab: tab.key, group: groupParam ?? undefined, ...over };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, String(v));
    return `?${p.toString()}`;
  };

  return (
    <div className="dn-page-wide">
      <h1>Review</h1>
      <p className="dn-hint">
        Review is <strong>{ws.requireReview ? "on" : "off"}</strong> for this workspace.{" "}
        {ws.requireReview ? "Agent writes wait here until a reviewer approves them." : "Agent writes apply immediately; open items can still be decided."}
      </p>

      <div className="dn-card dn-hint">
        <strong>Tasks, plans and RFCs.</strong>{" "}
        {linked ? (
          <>
            <Link href={`/review/${linked.slug}`}>Open the inbox</Link> · {linked.waiting} waiting for a decision.
          </>
        ) : (
          <>None yet. Agents submit to <code>/api/v1/w/{slug}/review/items</code> with a key of this workspace.</>
        )}
      </div>

      <div className="dn-queue__bar">
        <nav className="dn-tabs" aria-label="Changeset status">
          {QUEUE_TABS.map((t) => (
            <Link key={t.key} href={qs({ tab: t.key, page: undefined })} aria-current={t.key === tab.key ? "page" : undefined}>
              {t.label} <span className="dn-badge">{counts[t.status]}</span>
            </Link>
          ))}
        </nav>
        <form className="dn-queue__filter" method="get">
          <input type="hidden" name="tab" value={tab.key} />
          <label htmlFor="dn-group" className="dn-hint">
            Group
          </label>
          <select id="dn-group" name="group" className="dn-select" defaultValue={groupParam ?? "all"}>
            <option value="all">All groups</option>
            <option value="_root">Workspace root</option>
            {groupList.map((g) => (
              <option key={g.slug} value={g.slug}>
                {g.name}
              </option>
            ))}
          </select>
          <button className="dn-btn dn-btn--sm">Filter</button>
        </form>
      </div>

      {rows.length === 0 ? (
        <div className="dn-card dn-hint">No {tab.label.toLowerCase()} changesets.</div>
      ) : (
        <table className="dn-table dn-queue">
          <thead>
            <tr>
              <th>#</th>
              <th>Message</th>
              <th>Author</th>
              <th>Ops</th>
              <th>Status</th>
              <th>Created</th>
              <th>Decided</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`${base}/review/${r.number}`}>#{r.number}</Link>
                </td>
                <td>
                  <Link href={`${base}/review/${r.number}`}>{r.message.split("\n")[0]}</Link>
                </td>
                <td>
                  <code>{r.authorLabel}</code>
                </td>
                <td>{r.opCount}</td>
                <td>
                  <span className={STATUS_BADGE[r.status]}>{STATUS_LABEL[r.status]}</span>
                </td>
                <td>{formatUtc(r.createdAt)}</td>
                <td>{formatUtc(r.decidedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {pages > 1 && (
        <nav className="dn-pager" aria-label="Pages">
          {page > 1 && <Link href={qs({ page: String(page - 1) })}>← Previous</Link>}
          <span className="dn-hint">
            Page {page} of {pages}
          </span>
          {page < pages && <Link href={qs({ page: String(page + 1) })}>Next →</Link>}
        </nav>
      )}
    </div>
  );
}
