import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { renderMarkdown } from "@/lib/markdown";
import { approvedIsCurrent, formatRfc, loadReview } from "@/lib/reviews";
import { RevisionDiff } from "@/components/reader/RevisionDiff";
import { ReviewActions } from "@/components/review/ReviewActions";
import { formatUtc } from "@/components/review/labels";
import { REVIEW_STATUS_BADGE, REVIEW_STATUS_LABEL } from "@/components/review/review-labels";
import { commentAction, decideAction, resolveAction } from "./actions";
import "@/styles/diff.css";

type Params = { username: string; workspace: string; taskId: string };
type Search = { rev?: string; diff?: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  return { title: decodeURIComponent((await params).taskId) };
}

export default async function ReviewDocumentPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  const { username: owner, workspace: slug, taskId: raw } = await params;
  const taskId = decodeURIComponent(raw);
  const base = `/${owner}/${slug}`;
  const here = `${base}/rfcs/${encodeURIComponent(taskId)}`;
  const sp = await searchParams;
  const { workspace: ws, user, role } = await requireWorkspaceAccess(slug, { minRole: "viewer", restPath: `rfcs/${raw}` });
  const v = await loadReview(ws.id, { taskId }, true);
  if (!v) notFound();
  const d = v.doc;
  const isReviewer = roleAtLeast(role, "reviewer");

  const diffTo = Number(sp.diff) || null;
  const revN = Number(sp.rev) || d.currentRev;
  const shown = v.revisions.find((r) => r.rev === revN);
  if (!shown) notFound();
  const outcome = (rev: number) => v.decisions.filter((x) => x.rev === rev).at(-1)?.status;

  let body: React.ReactNode;
  if (diffTo && diffTo > 1) {
    const a = v.revisions.find((r) => r.rev === diffTo - 1);
    const b = v.revisions.find((r) => r.rev === diffTo);
    if (!a || !b) notFound();
    body = <RevisionDiff oldText={a.content} newText={b.content} oldLabel={`Revision ${a.rev}`} newLabel={`Revision ${b.rev}`} />;
  } else {
    const r = renderMarkdown(shown.content, { workspaceSlug: slug, pagePath: `rfcs/${taskId}`, urlBase: base });
    body = (
      <>
        {revN !== d.currentRev && (
          <div className="dn-banner dn-banner--warn">
            You are viewing revision {revN}. <a href={here}>Go to the current revision</a>
          </div>
        )}
        <div className="dn-md" dangerouslySetInnerHTML={{ __html: r.html }} />
      </>
    );
  }

  const selfSubmitted = !ws.allowSelfApproval && user && v.currentAuthor.authorType === "user" && v.currentAuthor.authorId === user.id;
  const canDecide = isReviewer && (d.status === "submitted" || d.status === "changes_requested") && revN === d.currentRev && !diffTo;
  const last = v.decisions.at(-1);
  const bind = (decision: "approve" | "reject" | "request_changes") => decideAction.bind(null, owner, slug, taskId, decision, d.currentRev);

  return (
    <div className="dn-page-wide dn-cs">
      <nav className="dn-hint dn-cs__crumbs">
        <Link href={`${base}/rfcs`}>RFCs</Link> / {d.kind === "rfc" ? formatRfc(d.rfcNo) : taskId}
      </nav>
      <header className="dn-cs__header">
        <h1 className="dn-cs__title">
          {d.title} {d.kind === "rfc" && <span className="dn-cs__num">{formatRfc(d.rfcNo)}</span>}
        </h1>
        <div className="dn-cs__meta">
          <span className={REVIEW_STATUS_BADGE[d.status]}>{REVIEW_STATUS_LABEL[d.status]}</span>
          <span>
            <code>{taskId}</code> · {d.kind === "rfc" ? "RFC / plan" : "task"}
            {d.kind === "task" && d.rfcNo && <> · refs {formatRfc(d.rfcNo)}</>} · revision {d.currentRev}
            {d.approvedRev && !approvedIsCurrent(d) && <> · last approved revision {d.approvedRev}</>}
          </span>
          <span>
            by <strong>{v.currentAuthor.authorLabel}</strong> on {formatUtc(v.currentAuthor.createdAt)}
          </span>
        </div>
        {last && last.rev === d.currentRev && last.status !== "approved" && (
          <div className={`dn-banner ${last.status === "rejected" ? "dn-banner--danger" : "dn-banner--warn"}`}>
            <strong>{REVIEW_STATUS_LABEL[last.status]}</strong> by {last.reviewerLabel} on {formatUtc(last.createdAt)}
            {last.reason && <p className="dn-cs__note">{last.reason}</p>}
          </div>
        )}
      </header>

      {body}

      <h2>Revisions</h2>
      <table className="dn-table">
        <thead>
          <tr>
            <th>Revision</th>
            <th>Author</th>
            <th>Date</th>
            <th>Outcome</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {[...v.revisions].reverse().map((r) => {
            const o = outcome(r.rev);
            return (
              <tr key={r.rev} className={r.rev === revN && !diffTo ? "is-current" : undefined}>
                <td>
                  <a href={`${here}?rev=${r.rev}`}>{r.rev}</a>
                </td>
                <td>{r.authorLabel}</td>
                <td>{formatUtc(r.createdAt)}</td>
                <td>
                  {o && <span className={REVIEW_STATUS_BADGE[o]}>{REVIEW_STATUS_LABEL[o]}</span>}
                  {o === "approved" && r.rev < d.currentRev && <span className="dn-hint"> superseded</span>}
                </td>
                <td>{r.rev > 1 && <a href={`${here}?diff=${r.rev}`}>Changes</a>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {v.decisions.length > 0 && (
        <>
          <h2>Decisions</h2>
          <ul className="dn-list">
            {[...v.decisions].reverse().map((x) => (
              <li key={x.id}>
                <span className={REVIEW_STATUS_BADGE[x.status]}>{REVIEW_STATUS_LABEL[x.status]}</span> revision {x.rev} by {x.reviewerLabel} on {formatUtc(x.createdAt)}
                {x.reason && <div className="dn-hint">{x.reason}</div>}
              </li>
            ))}
          </ul>
        </>
      )}

      <h2>Comments</h2>
      {v.comments.length === 0 ? (
        <p className="dn-hint">No comments.</p>
      ) : (
        <ul className="dn-list">
          {v.comments.map((c) => (
            <li key={c.id} className={c.resolved ? "dn-muted" : undefined}>
              <strong>{c.authorLabel}</strong> on revision {c.rev}, {formatUtc(c.createdAt)}
              {c.resolved && <span className="dn-badge"> resolved</span>}
              <div style={{ whiteSpace: "pre-wrap" }}>{c.body}</div>
              {isReviewer && (
                <form action={resolveAction.bind(null, owner, slug, taskId)}>
                  <input type="hidden" name="id" value={c.id} />
                  <input type="hidden" name="resolved" value={c.resolved ? "0" : "1"} />
                  <button className="dn-btn dn-btn--sm">{c.resolved ? "Reopen" : "Resolve"}</button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}

      {canDecide && (
        <ReviewActions
          sticky
          approveLabel={`Approve revision ${d.currentRev}`}
          approve={bind("approve")}
          reject={bind("reject")}
          requestChanges={bind("request_changes")}
          comment={commentAction.bind(null, owner, slug, taskId)}
          approveDisabledReason={selfSubmitted ? "You submitted this revision. Another reviewer must approve it." : null}
        />
      )}
    </div>
  );
}
