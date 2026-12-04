/**
 * Daily maintenance. Run from cron, e.g. `15 3 * * * cd /srv/dnotes/app && npm run maintenance`.
 *  1. Purge unlinked attachments older than 7 days.
 *  2. Purge workspaces soft-deleted more than 30 days ago (rows + attachment files).
 *
 *   npm run maintenance -- [--dry-run] [--attachment-days 7]
 */
import "dotenv/config";
import { purgeExpiredWorkspaces, purgeUnlinkedAttachments } from "../src/lib/maintenance";

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const i = args.indexOf("--attachment-days");
  const days = i >= 0 ? Number(args[i + 1]) || 7 : 7;
  const prefix = dryRun ? "[dry run] " : "";

  const att = await purgeUnlinkedAttachments({ days, dryRun });
  for (const l of att.lines) console.log(prefix + l);
  console.log(`${prefix}attachments: ${att.candidates} candidate(s), ${att.purged} purged`);

  const ws = await purgeExpiredWorkspaces({ dryRun });
  for (const l of ws.lines) console.log(prefix + l);
  console.log(`${prefix}workspaces: ${ws.candidates} expired, ${ws.purged} purged`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
