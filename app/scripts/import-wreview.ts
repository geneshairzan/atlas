/**
 * One-off import: wreview Postgres -> ATLAS RFC review. Dry run unless --apply.
 * Each wreview project goes to the ATLAS review project with the same slug (or --map from=to); missing ones are created.
 * --owner <email>: ATLAS user added as owner of every project this run creates (else nobody can open them).
 * Keeps every revision, decision, comment, RFC number and timestamp.
 * Documents whose task_id already exists in the project are skipped, so a re-run is safe.
 *
 *   WREVIEW_DATABASE_URL=postgres://... npm run import:wreview -- [--apply] [--owner me@example.com] [--map demo=my-project ...]
 */
import "dotenv/config";
import postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../src/db";
import { auditEvents, reviewComments, reviewDecisions, reviewDocuments, reviewMembers, reviewProjects, reviewRevisions, users } from "../src/db/schema";

type WDoc = { id: string; task_id: string; kind: "task" | "rfc"; rfc_no: number | null; status: "submitted" | "changes_requested" | "approved" | "rejected"; current_rev: number; approved_rev: number | null; created_at: Date; updated_at: Date };

const titleOf = (content: string, fallback: string) => /^#[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(content)?.[1].trim().slice(0, 300) ?? fallback;

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const map = new Map<string, string>();
  args.forEach((a, i) => {
    if (a === "--map") {
      const [from, to] = (args[i + 1] ?? "").split("=");
      if (!from || !to) throw new Error("--map expects from=to");
      map.set(from, to);
    }
  });
  const ownerEmail = args.includes("--owner") ? (args[args.indexOf("--owner") + 1] ?? "").toLowerCase() : null;
  const url = process.env.WREVIEW_DATABASE_URL;
  if (!url) throw new Error("WREVIEW_DATABASE_URL is required");
  const src = postgres(url, { max: 2 });
  const tag = apply ? "" : "[dry run] ";

  // Reviewer and commenter emails -> ATLAS user ids (null when the person has not signed in to ATLAS yet; the label keeps the email).
  const atlasUsers = new Map((await db.select({ id: users.id, email: users.email }).from(users)).map((u) => [u.email.toLowerCase(), u.id]));
  const uid = (email: string) => atlasUsers.get(email.toLowerCase()) ?? null;
  const ownerId = ownerEmail ? uid(ownerEmail) : null;
  if (ownerEmail && !ownerId) throw new Error(`--owner ${ownerEmail}: no ATLAS user with this email`);

  let totals = { docs: 0, skipped: 0, revisions: 0, decisions: 0, comments: 0 };
  const projects = await src<{ id: string; slug: string; rfc_seq: number }[]>`select id, slug, rfc_seq from projects order by slug`;
  for (const p of projects) {
    const slug = map.get(p.slug) ?? p.slug;
    const [existing] = await db.select().from(reviewProjects).where(eq(reviewProjects.slug, slug)).limit(1);
    if (!existing) console.log(`${tag}project ${p.slug}: creating review project "${slug}"${ownerId ? ` owned by ${ownerEmail}` : " with no members (pass --owner)"}`);
    const docs = await src<WDoc[]>`select id, task_id, kind, rfc_no, status, current_rev, approved_rev, created_at, updated_at from documents where project_id = ${p.id} order by created_at`;
    await db.transaction(async (tx) => {
      // Dry run: a missing project has no id yet; nothing below writes, so a placeholder is enough.
      let rp = existing ?? { id: "00000000-0000-0000-0000-000000000000", slug };
      if (!existing && apply) {
        [rp] = await tx.insert(reviewProjects).values({ slug, name: slug, createdBy: ownerId }).returning();
        if (ownerId) await tx.insert(reviewMembers).values({ projectId: rp.id, userId: ownerId, role: "owner" });
      }
      for (const d of docs) {
        const [exists] = await tx.select({ id: reviewDocuments.id }).from(reviewDocuments).where(and(eq(reviewDocuments.projectId, rp.id), eq(reviewDocuments.taskId, d.task_id))).limit(1);
        if (exists) {
          totals.skipped++;
          console.log(`${tag}${p.slug}/${d.task_id}: already in ${slug}, skipped`);
          continue;
        }
        const revs = await src<{ rev: number; content: string; author: string; created_at: Date }[]>`select rev, content, author, created_at from revisions where document_id = ${d.id} order by rev`;
        const decs = await src<{ rev: number; status: "approved" | "rejected" | "changes_requested"; reason: string; email: string; created_at: Date }[]>`
          select x.rev, x.status, x.reason, coalesce(u.email, '') as email, x.created_at from decisions x left join users u on u.id = x.reviewer_id where x.document_id = ${d.id} order by x.id`;
        const coms = await src<{ rev: number; body: string; email: string; resolved: boolean; created_at: Date }[]>`
          select c.rev, c.body, coalesce(u.email, '') as email, c.resolved, c.created_at from comments c left join users u on u.id = c.author_id where c.document_id = ${d.id} order by c.id`;
        const current = revs.find((r) => r.rev === d.current_rev);
        if (!current) throw new Error(`${p.slug}/${d.task_id}: current revision ${d.current_rev} missing in wreview`);
        totals = { ...totals, docs: totals.docs + 1, revisions: totals.revisions + revs.length, decisions: totals.decisions + decs.length, comments: totals.comments + coms.length };
        console.log(`${tag}${p.slug}/${d.task_id} -> ${slug}: ${d.kind}${d.rfc_no ? ` RFC-${String(d.rfc_no).padStart(4, "0")}` : ""}, ${d.status}, ${revs.length} rev, ${decs.length} decision, ${coms.length} comment`);
        if (!apply) continue;
        const [doc] = await tx
          .insert(reviewDocuments)
          .values({ projectId: rp.id, taskId: d.task_id, kind: d.kind, rfcNo: d.rfc_no, title: titleOf(current.content, d.task_id), status: d.status, currentRev: d.current_rev, approvedRev: d.approved_rev, createdAt: d.created_at, updatedAt: d.updated_at })
          .returning({ id: reviewDocuments.id });
        if (revs.length)
          await tx.insert(reviewRevisions).values(revs.map((r) => ({ documentId: doc.id, rev: r.rev, content: r.content, authorType: "token" as const, authorId: null, authorLabel: r.author, createdAt: r.created_at })));
        if (decs.length)
          await tx.insert(reviewDecisions).values(decs.map((x) => ({ documentId: doc.id, rev: x.rev, status: x.status, reason: x.reason, reviewerId: uid(x.email), reviewerLabel: x.email || "wreview", createdAt: x.created_at })));
        if (coms.length)
          await tx.insert(reviewComments).values(coms.map((c) => ({ documentId: doc.id, rev: c.rev, body: c.body, authorId: uid(c.email), authorLabel: c.email || "wreview", resolved: c.resolved, createdAt: c.created_at })));
      }
      if (apply) {
        // Keep RFC numbering continuous: the next new RFC follows the highest imported one.
        await tx.update(reviewProjects).set({ rfcSeq: sql`greatest(${reviewProjects.rfcSeq}, ${p.rfc_seq}, (select coalesce(max(rfc_no), 0) from ${reviewDocuments} where project_id = ${rp.id} and kind = 'rfc'))` }).where(eq(reviewProjects.id, rp.id));
        await tx.insert(auditEvents).values({ workspaceId: null, actorType: "system", actorLabel: "import:wreview", action: "review.import", entityType: "review_project", entityId: rp.id, after: { from: p.slug, project: slug, documents: docs.length } });
      }
    });
  }
  console.log(`${tag}imported ${totals.docs} document(s), ${totals.revisions} revision(s), ${totals.decisions} decision(s), ${totals.comments} comment(s); skipped ${totals.skipped}`);
  await src.end();
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
