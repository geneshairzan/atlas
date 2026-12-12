import Link from "next/link";
import type { Metadata } from "next";
import { requireWorkspaceAccess } from "@/lib/access";
import { parseAuditFilters, queryAudit, type AuditRow } from "@/components/review/audit-query";
import { formatUtc } from "@/components/review/labels";
import "@/styles/diff.css";

export const metadata: Metadata = { title: "Audit log" };

type Params = { username: string; workspace: string };
type Search = Record<string, string | string[] | undefined>;

const PAGE_SIZE = 50;

function target(r: AuditRow): string {
  const pick = (v: unknown, k: string) => (v && typeof v === "object" && k in v ? String((v as Record<string, unknown>)[k]) : null);
  const oldPath = pick(r.before, "path");
  const path = pick(r.after, "new_path") ?? pick(r.after, "path") ?? oldPath;
  if (oldPath && path && oldPath !== path) return `${r.entityType}: ${oldPath} → ${path}`;
  if (path) return `${r.entityType}: ${path}`;
  return r.entityId ? `${r.entityType}: ${r.entityId}` : r.entityType;
}

const hasDetail = (v: unknown) => v !== null && v !== undefined;

export default async function AuditPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  const { username: owner, workspace: slug } = await params;
  const base = `/${owner}/${slug}`;
  const sp = await searchParams;
  const { workspace: ws } = await requireWorkspaceAccess(slug, { minRole: "reviewer", restPath: "audit" });

  const filters = parseAuditFilters(sp);
  const pageRaw = Array.isArray(sp.page) ? sp.page[0] : sp.page;
  const page = Math.max(1, Number(pageRaw) || 1);
  const { rows, total } = await queryAudit(ws.id, filters, page, PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const filterQs = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) filterQs.set(k, v);
  const pageHref = (p: number) => {
    const q = new URLSearchParams(filterQs);
    q.set("page", String(p));
    return `?${q.toString()}`;
  };
  const exportHref = (format: "csv" | "json") => {
    const q = new URLSearchParams(filterQs);
    q.set("format", format);
    return `/api/v1${base}/audit?${q.toString()}`;
  };

  return (
    <div className="dn-page-wide dn-audit">
      <h1>Audit log</h1>
      <p className="dn-hint">Append-only record of every change in this workspace. Times are UTC.</p>

      <form method="get" className="dn-audit__filters">
        <div className="dn-field">
          <label htmlFor="f-actor">Actor</label>
          <input id="f-actor" name="actor" className="dn-input" placeholder="email or token:name" defaultValue={filters.actor ?? ""} />
        </div>
        <div className="dn-field">
          <label htmlFor="f-action">Action</label>
          <input id="f-action" name="action" className="dn-input" placeholder="page. / changeset.approve" defaultValue={filters.action ?? ""} />
        </div>
        <div className="dn-field">
          <label htmlFor="f-path">Page path</label>
          <input id="f-path" name="path" className="dn-input" placeholder="group/page" defaultValue={filters.path ?? ""} />
        </div>
        <div className="dn-field">
          <label htmlFor="f-from">From</label>
          <input id="f-from" name="from" type="date" className="dn-input" defaultValue={filters.from ?? ""} />
        </div>
        <div className="dn-field">
          <label htmlFor="f-to">To</label>
          <input id="f-to" name="to" type="date" className="dn-input" defaultValue={filters.to ?? ""} />
        </div>
        <div className="dn-audit__filter-actions">
          <button className="dn-btn dn-btn--primary dn-btn--sm">Apply</button>
          <Link href={`${base}/audit`} className="dn-btn dn-btn--sm">
            Clear
          </Link>
        </div>
      </form>

      <div className="dn-audit__bar">
        <span className="dn-hint">
          {total} event{total === 1 ? "" : "s"}
        </span>
        <span className="dn-audit__export">
          Export:{" "}
          <a className="dn-btn dn-btn--sm" href={exportHref("csv")}>
            CSV
          </a>{" "}
          <a className="dn-btn dn-btn--sm" href={exportHref("json")}>
            JSON
          </a>
        </span>
      </div>

      {rows.length === 0 ? (
        <div className="dn-card dn-hint">No events match these filters.</div>
      ) : (
        <table className="dn-table dn-audit__table">
          <thead>
            <tr>
              <th>Time (UTC)</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Target</th>
              <th>Changeset</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="dn-audit__ts">{formatUtc(r.ts).replace(" UTC", "")}</td>
                <td>
                  <code>{r.actorLabel}</code>
                </td>
                <td>
                  <code>{r.action}</code>
                </td>
                <td>
                  {target(r)}
                  {(hasDetail(r.before) || hasDetail(r.after)) && (
                    <details className="dn-audit__detail">
                      <summary>Before / after</summary>
                      <div className="dn-audit__json">
                        <div>
                          <div className="dn-hint">Before</div>
                          <pre>{hasDetail(r.before) ? JSON.stringify(r.before, null, 2) : "—"}</pre>
                        </div>
                        <div>
                          <div className="dn-hint">After</div>
                          <pre>{hasDetail(r.after) ? JSON.stringify(r.after, null, 2) : "—"}</pre>
                        </div>
                      </div>
                    </details>
                  )}
                </td>
                <td>{r.changesetNumber !== null ? <Link href={`${base}/review/${r.changesetNumber}`}>#{r.changesetNumber}</Link> : ""}</td>
                <td title={r.userAgent ?? undefined}>{r.ip ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {pages > 1 && (
        <nav className="dn-pager" aria-label="Pages">
          {page > 1 && <Link href={pageHref(page - 1)}>← Newer</Link>}
          <span className="dn-hint">
            Page {page} of {pages}
          </span>
          {page < pages && <Link href={pageHref(page + 1)}>Older →</Link>}
        </nav>
      )}
    </div>
  );
}
