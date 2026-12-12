/**
 * Row types the UI works with. The Go backend returns these shapes (camelCase, ISO times revived to Date by `be()`).
 * Mirrors the database schema in app/backend/migrations; keep in sync when a migration adds a column the UI needs.
 */

export type Role = "owner" | "admin" | "reviewer" | "viewer";
export type ReviewRole = "owner" | "reviewer" | "viewer";
export type ActorType = "user" | "token" | "system";
export type ChangesetStatus = "pending" | "applied" | "rejected" | "changes_requested";

export type User = {
  id: string;
  sentraId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  username: string | null;
  avatarUrl: string | null;
  isPlatformAdmin: boolean;
  canCreateWorkspace: boolean;
  sentraRoles: string[];
  lastLoginAt: Date | null;
  createdAt: Date;
};

export type Workspace = {
  id: string;
  name: string;
  slug: string;
  description: string;
  visibility: "private" | "public";
  requireReview: boolean;
  allowSelfApproval: boolean;
  noindex: boolean;
  createdBy: string | null;
  deletedAt: Date | null;
  createdAt: Date;
};

export type ApiToken = {
  id: string;
  workspaceId: string | null;
  userId: string | null;
  reviewProjectId: string | null;
  name: string;
  prefix: string;
  scopes: string[];
  groupScope: string[] | null;
  createdBy: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
};

export type Group = {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  description: string;
  position: number;
  createdAt: Date;
};

export type Page = {
  id: string;
  workspaceId: string;
  groupId: string | null;
  slug: string;
  path: string;
  title: string;
  headRevisionId: string | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type Revision = {
  id: string;
  pageId: string;
  changesetId: string;
  number: number;
  path: string;
  title: string;
  content: string;
  contentHash: string;
  deleted: boolean;
  createdAt: Date;
};

export type Attachment = {
  id: string;
  workspaceId: string;
  sha256: string;
  filename: string;
  mime: string;
  size: number;
  blobKey: string;
  uploadedByType: ActorType;
  uploadedById: string | null;
  firstLinkedAt: Date | null;
  createdAt: Date;
};

export type Changeset = {
  id: string;
  workspaceId: string;
  number: number;
  authorType: ActorType;
  authorUserId: string | null;
  authorTokenId: string | null;
  message: string;
  status: ChangesetStatus;
  idempotencyKey: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  createdAt: Date;
};

export type ReviewProject = {
  id: string;
  slug: string;
  name: string;
  rfcSeq: number;
  allowSelfApproval: boolean;
  createdBy: string | null;
  createdAt: Date;
};

export type ReviewDocument = {
  id: string;
  projectId: string;
  taskId: string;
  kind: "task" | "rfc";
  rfcNo: number | null;
  title: string;
  status: "submitted" | "changes_requested" | "approved" | "rejected";
  currentRev: number;
  approvedRev: number | null;
  createdAt: Date;
  updatedAt: Date;
};
