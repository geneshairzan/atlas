import { sql } from "drizzle-orm";
import { pgView,
  pgTable,
  pgEnum,
  uuid,
  text,
  boolean,
  timestamp,
  integer,
  bigint,
  bigserial,
  jsonb,
  primaryKey,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

export const visibilityEnum = pgEnum("visibility", ["private", "public"]);
export const roleEnum = pgEnum("member_role", ["owner", "admin", "reviewer", "viewer"]);
export const actorTypeEnum = pgEnum("actor_type", ["user", "token", "system"]);
export const changesetStatusEnum = pgEnum("changeset_status", [
  "pending",
  "applied",
  "rejected",
  "changes_requested",
]);
export const opEnum = pgEnum("changeset_op", [
  "upsert",
  "delete",
  "move",
  "group.create",
  "group.rename",
  "group.delete",
]);

const ts = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Local mirror of a SENTRA identity. SENTRA owns sign-in, passwords and bans.
 * sentraId = SENTRA `auth_id` (stable across services). Flags are refreshed from
 * SENTRA roles/permissions on every sign-in.
 */
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  sentraId: text("sentra_id").notNull().unique(),
  email: text("email").notNull(),
  emailVerified: boolean("email_verified").notNull().default(false),
  name: text("name").notNull(),
  /** Public handle used by /[username] (the user dashboard). Lowercase, derived from the name. */
  username: text("username"),
  avatarUrl: text("avatar_url"),
  isPlatformAdmin: boolean("is_platform_admin").notNull().default(false),
  canCreateWorkspace: boolean("can_create_workspace").notNull().default(false),
  sentraRoles: text("sentra_roles").array().notNull().default([]),
  lastLoginAt: ts("last_login_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("users_email_idx").on(t.email),
  uniqueIndex("users_username_uq").on(sql`lower(${t.username})`).where(sql`${t.username} is not null`),
]);

/** id = sha256(cookie token). The raw token only lives in the cookie. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    userAgent: text("user_agent"),
    ip: text("ip"),
    lastSeenAt: ts("last_seen_at"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/**
 * Pending workspace membership for an email with no SENTRA account yet (or not yet signed in).
 * Applied on the first sign-in whose SENTRA email matches and is verified.
 */
export const invites = pgTable(
  "invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("invites_email_idx").on(t.email)],
);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description").notNull().default(""),
  visibility: visibilityEnum("visibility").notNull().default("private"),
  requireReview: boolean("require_review").notNull().default(true),
  allowSelfApproval: boolean("allow_self_approval").notNull().default(false),
  noindex: boolean("noindex").notNull().default(false),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  deletedAt: ts("deleted_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** Old slugs redirect to the workspace. */
export const slugHistory = pgTable("slug_history", {
  slug: text("slug").primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const members = pgTable(
  "members",
  {
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** Raw token format: `at_<random>`; stored as sha256. `prefix` = first 10 chars, for display.
 *  A token belongs to exactly one of: a workspace (`workspaceId`), a review project (`reviewProjectId`) or a user (`userId`).
 *  User keys act across every workspace and review project that user is a member of. */
export const apiTokens = pgTable("api_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  reviewProjectId: uuid("review_project_id").references(() => reviewProjects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  prefix: text("prefix").notNull(),
  scopes: text("scopes").array().notNull(), // "read" | "write"
  groupScope: text("group_scope").array(), // null = all groups; "" = root
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "cascade" }),
  lastUsedAt: ts("last_used_at"),
  revokedAt: ts("revoked_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("api_tokens_user_idx").on(t.userId)]);

/** Custom groups. Root is implicit (groupId null on pages). */
export const groups = pgTable(
  "groups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    position: integer("position").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("groups_ws_slug_uq").on(t.workspaceId, t.slug)],
);

/** path = "page-slug" (root) or "group-slug/page-slug". Unique per workspace among live pages. */
export const pages = pgTable(
  "pages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").references(() => groups.id),
    slug: text("slug").notNull(),
    path: text("path").notNull(),
    title: text("title").notNull(),
    headRevisionId: uuid("head_revision_id"),
    deletedAt: ts("deleted_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("pages_ws_path_idx").on(t.workspaceId, t.path)],
);

export const revisions = pgTable(
  "revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pageId: uuid("page_id").notNull().references(() => pages.id, { onDelete: "cascade" }),
    changesetId: uuid("changeset_id").notNull().references(() => changesets.id),
    number: integer("number").notNull(),
    path: text("path").notNull(),
    title: text("title").notNull(),
    content: text("content").notNull(),
    contentHash: text("content_hash").notNull(),
    deleted: boolean("deleted").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("revisions_page_number_uq").on(t.pageId, t.number)],
);

export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    blobKey: text("blob_key").notNull(), // relative path under STORAGE_DIR
    uploadedByType: actorTypeEnum("uploaded_by_type").notNull(),
    uploadedById: uuid("uploaded_by_id"),
    firstLinkedAt: ts("first_linked_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("attachments_ws_sha_uq").on(t.workspaceId, t.sha256)],
);

export const changesets = pgTable(
  "changesets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    number: integer("number").notNull(), // per-workspace sequence, shown as #N
    authorType: actorTypeEnum("author_type").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    authorTokenId: uuid("author_token_id").references(() => apiTokens.id, { onDelete: "set null" }),
    message: text("message").notNull(),
    status: changesetStatusEnum("status").notNull(),
    idempotencyKey: text("idempotency_key"),
    decidedBy: uuid("decided_by").references(() => users.id, { onDelete: "set null" }),
    decidedAt: ts("decided_at"),
    decisionNote: text("decision_note"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("changesets_ws_number_uq").on(t.workspaceId, t.number),
    uniqueIndex("changesets_ws_idem_uq").on(t.workspaceId, t.idempotencyKey),
    index("changesets_ws_status_idx").on(t.workspaceId, t.status),
  ],
);

/**
 * One operation inside a changeset.
 * upsert: path, content, baseRevisionId (null = must not exist)
 * delete: path, baseRevisionId
 * move: path -> newPath, baseRevisionId
 * group.create: groupSlug, meta {name, description}
 * group.rename: groupSlug, meta {name?, description?, newSlug?}
 * group.delete: groupSlug
 */
export const changesetOps = pgTable(
  "changeset_ops",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    changesetId: uuid("changeset_id").notNull().references(() => changesets.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    op: opEnum("op").notNull(),
    path: text("path"),
    newPath: text("new_path"),
    groupSlug: text("group_slug"),
    content: text("content"),
    baseRevisionId: uuid("base_revision_id"),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
  },
  (t) => [uniqueIndex("changeset_ops_seq_uq").on(t.changesetId, t.seq)],
);

/** Append-only. Never update or delete rows. */
export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id"),
    ts: ts("ts").notNull().defaultNow(),
    actorType: actorTypeEnum("actor_type").notNull(),
    actorId: uuid("actor_id"),
    actorLabel: text("actor_label").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    before: jsonb("before"),
    after: jsonb("after"),
    changesetId: uuid("changeset_id"),
    ip: text("ip"),
    userAgent: text("user_agent"),
  },
  (t) => [index("audit_ws_ts_idx").on(t.workspaceId, t.ts)],
);

export const reviewKindEnum = pgEnum("review_kind", ["task", "rfc"]);
export const reviewStatusEnum = pgEnum("review_status", ["submitted", "changes_requested", "approved", "rejected"]);
export const reviewDecisionEnum = pgEnum("review_decision", ["approved", "changes_requested", "rejected"]);

export const reviewRoleEnum = pgEnum("review_role", ["owner", "reviewer", "viewer"]);

/**
 * ATLAS Review is a separate feature from document workspaces: its own projects, members and tokens.
 * Always private to project members.
 */
export const reviewProjects = pgTable("review_projects", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  rfcSeq: integer("rfc_seq").notNull().default(0), // last RFC number allocated in this project
  allowSelfApproval: boolean("allow_self_approval").notNull().default(false),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull().defaultNow(),
  /** Linked document workspace (one review project per workspace); null = standalone project. */
  workspaceId: uuid("workspace_id").unique().references(() => workspaces.id, { onDelete: "cascade" }),
});

/** Effective review role: review member, or workspace member of a linked project. Defined in migration 0004. */
export const reviewAccess = pgView("review_access", {
  projectId: uuid("project_id").notNull(),
  userId: uuid("user_id").notNull(),
  role: text("role").$type<ReviewRole>().notNull(),
}).existing();

export const reviewMembers = pgTable(
  "review_members",
  {
    projectId: uuid("project_id").notNull().references(() => reviewProjects.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: reviewRoleEnum("role").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index("review_members_user_idx").on(t.userId)],
);

/**
 * A task, plan or RFC that an agent submits as Markdown for a human decision.
 * kind "rfc" gets a per-project rfcNo; a task may reference one.
 */
export const reviewDocuments = pgTable(
  "review_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull().references(() => reviewProjects.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    kind: reviewKindEnum("kind").notNull(),
    rfcNo: integer("rfc_no"),
    title: text("title").notNull(),
    status: reviewStatusEnum("status").notNull().default("submitted"),
    currentRev: integer("current_rev").notNull().default(1),
    approvedRev: integer("approved_rev"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("review_documents_task_uq").on(t.projectId, t.taskId),
    uniqueIndex("review_documents_rfc_uq").on(t.projectId, t.rfcNo).where(sql`${t.kind} = 'rfc'`),
    index("review_documents_status_idx").on(t.projectId, t.status, t.updatedAt),
  ],
);

/** Immutable: one full body per revision. */
export const reviewRevisions = pgTable(
  "review_revisions",
  {
    documentId: uuid("document_id").notNull().references(() => reviewDocuments.id, { onDelete: "cascade" }),
    rev: integer("rev").notNull(),
    content: text("content").notNull(),
    authorType: actorTypeEnum("author_type").notNull(),
    authorId: uuid("author_id"), // user id or token id, by authorType
    authorLabel: text("author_label").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.rev] })],
);

export const reviewDecisions = pgTable(
  "review_decisions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    documentId: uuid("document_id").notNull().references(() => reviewDocuments.id, { onDelete: "cascade" }),
    rev: integer("rev").notNull(),
    status: reviewDecisionEnum("status").notNull(),
    reason: text("reason").notNull().default(""),
    reviewerId: uuid("reviewer_id").references(() => users.id, { onDelete: "set null" }),
    reviewerLabel: text("reviewer_label").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("review_decisions_doc_idx").on(t.documentId, t.id)],
);

export const reviewComments = pgTable(
  "review_comments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    documentId: uuid("document_id").notNull().references(() => reviewDocuments.id, { onDelete: "cascade" }),
    rev: integer("rev").notNull(),
    body: text("body").notNull(),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    authorLabel: text("author_label").notNull(),
    resolved: boolean("resolved").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("review_comments_doc_idx").on(t.documentId, t.id)],
);

export type User = typeof users.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type Role = (typeof roleEnum.enumValues)[number];
export type Page = typeof pages.$inferSelect;
export type Revision = typeof revisions.$inferSelect;
export type Group = typeof groups.$inferSelect;
export type Changeset = typeof changesets.$inferSelect;
export type ChangesetOp = typeof changesetOps.$inferSelect;
export type ApiToken = typeof apiTokens.$inferSelect;
export type Attachment = typeof attachments.$inferSelect;
export type ReviewDocument = typeof reviewDocuments.$inferSelect;
export type ReviewProject = typeof reviewProjects.$inferSelect;
export type ReviewRole = (typeof reviewRoleEnum.enumValues)[number];
