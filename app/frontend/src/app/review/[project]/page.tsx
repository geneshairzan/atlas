import Link from "next/link";
import type { Metadata } from "next";
import { formatRfc, listReviews, projectPath, reviewCounts } from "@/lib/reviews";
import { requireReviewAccess } from "@/lib/review-projects";
import { formatUtc } from "@/components/review/labels";
import { REVIEW_STATUS_BADGE, REVIEW_STATUS_LABEL, REVIEW_TABS } from "@/components/review/review-labels";
import "@/styles/diff.css";

export const metadata: Metadata = { title: "Review" };

type Params = { project: string };
type Search = { tab?: string; kind?: string };

/** Inbox of tasks, plans and RFCs that agents submitted for review. Members only. */
export default async function RfcInboxPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  const { project: slug } = await params;
  const base = projectPath(slug);
  const sp = await searchParams;
  const { project, role } = await requireReviewAccess(slug);
  const tab = REVIEW_TABS.find((t) => t.key === sp.tab) ?? REVIEW_TABS[0];
  const kind = sp.kind === "rfc" || sp.kind === "task" ? sp.kind : undefined;
  const [counts, rows] = await Promise.all([reviewCounts(project.id), listReviews(project.id, { status: tab.status ?? undefined, kind })]);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const qs = (o: Search) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ tab: tab.key, kind, ...o })) if (v) p.set(k, v);
    return `?${p}`;
  };

  return (
    <div className="dn-page-wide">
      <nav className="dn-hint dn-cs__crumbs">
        <Link href="/review">Review</Link> / {project.name}
        {role === "owner" && <> · <Link href={`${base}/settings`}>Settings</Link></>}
      </nav>
      <h1>{project.name}</h1>
      <p className="dn-hint">
        Agents submit Markdown through the API. You approve, reject or request changes; agents read the decision back by task id or RFC number.
      </p>
      <div className="dn-queue__bar">
        <nav className="dn-tabs" aria-label="Status">
          {REVIEW_TABS.map((t) => (
            <Link key={t.key} href={qs({ tab: t.key })} aria-current={t.key === tab.key ? "page" : undefined}>
              {t.label} <span className="dn-badge">{t.status ? counts[t.status] : total}</span>
            </Link>
          ))}
        </nav>
        <nav className="dn-tabs" aria-label="Kind">
          <Link href={qs({ kind: undefined })} aria-current={!kind ? "page" : undefined}>All kinds</Link>
          <Link href={qs({ kind: "rfc" })} aria-current={kind === "rfc" ? "page" : undefined}>RFCs and plans</Link>
          <Link href={qs({ kind: "task" })} aria-current={kind === "task" ? "page" : undefined}>Tasks</Link>
        </nav>
      </div>

      {rows.length === 0 ? (
        <div className="dn-card dn-hint">Nothing here.</div>
      ) : (
        <table className="dn-table dn-queue">
          <thead>
            <tr>
              <th>Ref</th>
              <th>Title</th>
              <th>Status</th>
              <th>Rev</th>
              <th>Comments</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ doc: d, openComments }) => {
              const href = `${base}/${encodeURIComponent(d.taskId)}`;
              return (
                <tr key={d.id}>
                  <td>
                    <Link href={href}>
                      <code>{d.kind === "rfc" ? formatRfc(d.rfcNo) : d.taskId}</code>
                    </Link>
                  </td>
                  <td>
                    <Link href={href}>{d.title}</Link>
                    {d.kind === "task" && d.rfcNo && <span className="dn-hint"> · {formatRfc(d.rfcNo)}</span>}
                  </td>
                  <td>
                    <span className={REVIEW_STATUS_BADGE[d.status]}>{REVIEW_STATUS_LABEL[d.status]}</span>
                  </td>
                  <td>{d.currentRev}</td>
                  <td>{openComments || ""}</td>
                  <td>{formatUtc(d.updatedAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
