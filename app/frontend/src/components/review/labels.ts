import type { Changeset } from "@/db/schema";

export type ChangesetStatus = Changeset["status"];
export type FileKind = "added" | "modified" | "deleted" | "moved" | "group";

export const STATUS_LABEL: Record<ChangesetStatus, string> = {
  pending: "Pending review",
  changes_requested: "Changes requested",
  applied: "Applied",
  rejected: "Rejected",
};

export const STATUS_BADGE: Record<ChangesetStatus, string> = {
  pending: "dn-badge dn-badge--warn",
  changes_requested: "dn-badge dn-badge--info",
  applied: "dn-badge dn-badge--ok",
  rejected: "dn-badge dn-badge--danger",
};

/** Queue tabs, in display order. URL value -> status. */
export const QUEUE_TABS: { key: string; status: ChangesetStatus; label: string }[] = [
  { key: "pending", status: "pending", label: "Pending" },
  { key: "changes-requested", status: "changes_requested", label: "Changes requested" },
  { key: "applied", status: "applied", label: "Applied" },
  { key: "rejected", status: "rejected", label: "Rejected" },
];

export const KIND_LETTER: Record<FileKind, string> = { added: "A", modified: "M", deleted: "D", moved: "R", group: "G" };
export const KIND_TITLE: Record<FileKind, string> = {
  added: "Added",
  modified: "Modified",
  deleted: "Deleted",
  moved: "Moved",
  group: "Group change",
};

export function formatUtc(d: Date | string | null | undefined): string {
  if (!d) return "";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
}

/** Stable DOM id for a file anchor in the changeset view. */
export const fileAnchor = (seq: number) => `file-${seq}`;
