import type { ReviewStatus } from "@/lib/reviews";

export const REVIEW_STATUS_LABEL: Record<ReviewStatus, string> = {
  submitted: "Waiting for review",
  changes_requested: "Changes requested",
  approved: "Approved",
  rejected: "Rejected",
};

export const REVIEW_STATUS_BADGE: Record<ReviewStatus, string> = {
  submitted: "dn-badge dn-badge--warn",
  changes_requested: "dn-badge dn-badge--info",
  approved: "dn-badge dn-badge--ok",
  rejected: "dn-badge dn-badge--danger",
};

export const REVIEW_TABS: { key: string; status: ReviewStatus | null; label: string }[] = [
  { key: "submitted", status: "submitted", label: "Waiting" },
  { key: "changes-requested", status: "changes_requested", label: "Changes requested" },
  { key: "approved", status: "approved", label: "Approved" },
  { key: "rejected", status: "rejected", label: "Rejected" },
  { key: "all", status: null, label: "All" },
];
