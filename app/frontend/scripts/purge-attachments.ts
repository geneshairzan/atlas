/**
 * Delete unlinked attachments older than N days (default 7). See src/lib/maintenance.ts.
 *
 *   npx tsx scripts/purge-attachments.ts [--days 7] [--dry-run]
 */
import "dotenv/config";
import { purgeUnlinkedAttachments } from "../src/lib/maintenance";

async function main() {
  const args = process.argv.slice(2);
  const i = args.indexOf("--days");
  const days = i >= 0 ? Number(args[i + 1]) || 7 : 7;
  const r = await purgeUnlinkedAttachments({ days, dryRun: args.includes("--dry-run") });
  for (const l of r.lines) console.log(l);
  console.log(`${r.dryRun ? "dry run: " : ""}${r.candidates} candidate(s), ${r.purged} ${r.dryRun ? "would be " : ""}purged`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
