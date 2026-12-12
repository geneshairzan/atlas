import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { requireWorkspaceAccess, roleAtLeast } from "@/lib/access";
import { buildFileViews, loadChangeset } from "@/components/review/data";
import { ChangesetFiles } from "@/components/review/ChangesetFiles";
import { ReviewActions } from "@/components/review/ReviewActions";
import { KIND_LETTER, KIND_TITLE, STATUS_BADGE, STATUS_LABEL, fileAnchor, formatUtc } from "@/components/review/labels";
import { approveAction, rejectAction, requestChangesAction } from "./actions";
import "@/styles/diff.css";

type Params = { username: string; workspace: string; number: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { number } = await params;
  return { title: `Changeset #${number}` };
}

export default async function ChangesetPage({ params }: { params: Promise<Params> }) {
  const { username: owner, workspace: slug, number: raw } = await params;
  const base = `/${owner}/${slug}`;
  const number = Number(raw);
  if (!Number.isInteger(number) || number < 1) notFound();
  const access = await requireWorkspaceAccess(slug, { restPath: `review/${raw}` });
  const { workspace: ws, user, role } = access;
  const isReviewer = roleAtLeast(role, "reviewer");

  const meta = await loadChangeset(ws.id, number);
  if (!meta) notFound();
  const cs = meta.changeset;
  // Only applied changesets are history visible to readers; pending/rejected need reviewer.
  if (cs.status !== "applied" && !isReviewer) notFound();

  const files = await buildFileViews(cs.id, ws);
  const isOpen = cs.status === "pending" || cs.status === "changes_requested";
  const anyStale = isOpen && files.some((f) => f.stale);
  const additions = files.reduce((n, f) => n + (f.diff?.additions ?? 0), 0);
  const deletions = files.reduce((n, f) => n + (f.diff?.deletions ?? 0), 0);

  let approveDisabledReason: string | null = null;
  if (anyStale) approveDisabledReason = "Cannot approve: one or more pages changed since this changeset was written.";
  else if (!ws.allowSelfApproval && user && (meta.tokenOwnerId === user.id || cs.authorUserId === user.id))
    approveDisabledReason = "You wrote this changeset (or created its token). Another reviewer must approve it.";

  const [title, ...bodyLines] = cs.message.split("\n");
  const body = bodyLines.join("\n").trim();

  return (
    <div className="dn-page-wide dn-cs">
      <nav className="dn-hint dn-cs__crumbs">
        <Link href={`${base}/review`}>Review</Link> / #{cs.number}
      </nav>
      <header className="dn-cs__header">
        <h1 className="dn-cs__title">
          {title} <span className="dn-cs__num">#{cs.number}</span>
        </h1>
        {body && <pre className="dn-cs__body">{body}</pre>}
        <div className="dn-cs__meta">
          <span className={STATUS_BADGE[cs.status]}>{STATUS_LABEL[cs.status]}</span>
          <span>
            <strong>{meta.authorLabel}</strong> wrote {files.length} file{files.length === 1 ? "" : "s"} on {formatUtc(cs.createdAt)}
          </span>
          <span className="dn-file__stats">
            <span className="dn-add-count">+{additions}</span> <span className="dn-del-count">−{deletions}</span>
          </span>
        </div>
        {cs.decidedAt && (
          <div className={`dn-banner ${cs.status === "rejected" ? "dn-banner--danger" : cs.status === "changes_requested" ? "dn-banner--warn" : ""}`}>
            <strong>{STATUS_LABEL[cs.status]}</strong> by {meta.decidedByLabel ?? "unknown"} on {formatUtc(cs.decidedAt)}
            {cs.decisionNote && <p className="dn-cs__note">{cs.decisionNote}</p>}
          </div>
        )}
        {anyStale && (
          <div className="dn-banner dn-banner--warn">
            Conflict: some pages changed after this changeset was written. Approval is disabled. Reject it or request changes so the agent can rebase.
          </div>
        )}
      </header>

      {cs.status === "pending" && isReviewer && (
        <ReviewActions
          approve={approveAction.bind(null, owner, slug, number)}
          reject={rejectAction.bind(null, owner, slug, number)}
          requestChanges={requestChangesAction.bind(null, owner, slug, number)}
          approveDisabledReason={approveDisabledReason}
        />
      )}

      <div className="dn-cs__layout">
        <aside className="dn-cs__filelist" aria-label="Files in this changeset">
          <ul>
            {files.map((f) => (
              <li key={f.seq}>
                <a href={`#${fileAnchor(f.seq)}`} title={KIND_TITLE[f.kind]}>
                  <span className={`dn-kind dn-kind--${f.kind}`}>{KIND_LETTER[f.kind]}</span>
                  <span className="dn-cs__filename">
                    {f.kind === "group" ? `group: ${f.group}` : f.kind === "moved" ? f.newPath : f.path}
                  </span>
                  {f.stale && isOpen && <span className="dn-badge dn-badge--warn">stale</span>}
                  {f.diff && (
                    <span className="dn-file__stats">
                      <span className="dn-add-count">+{f.diff.additions}</span> <span className="dn-del-count">−{f.diff.deletions}</span>
                    </span>
                  )}
                </a>
              </li>
            ))}
          </ul>
        </aside>
        <div className="dn-cs__main">
          <ChangesetFiles files={files} stalePending={isOpen} />
        </div>
      </div>
    </div>
  );
}
