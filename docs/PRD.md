# ATLAS: Product Requirements Document

| Field | Value |
|---|---|
| Product | ATLAS |
| Author | Genesha Irzan |
| Status | v1.0 (built; decisions in Section 14) |
| Date | 2026-12-04 |

## 1. Summary

- ATLAS is a multi-workspace knowledge management system.
- Each workspace is an LLM-maintained wiki, like the local wiki at `http://localhost:10001/`, but hosted, multi-user and access-controlled.
- Content is written **only through an API**, by LLM agents using a ATLAS skill. Humans read, review and administer. They do not type pages.
- Pattern source: Karpathy "LLM Wiki" (raw sources, wiki pages, schema; operations: ingest, query, lint; files: `index.md`, `log.md`).
- Each workspace can require **review** of agent writes. Review shows a git-style diff.
- Every change in a workspace is logged.

## 2. Goals and non-goals

| Goals | Non-goals (v1) |
|---|---|
| Authenticated users create workspaces | Human page editor in the UI |
| Workspace reachable at `domain.com/[workspace-slug]` | Real-time collaboration |
| API-only content input | Vector search or RAG (index plus full-text search only) |
| Per-workspace review toggle with diff | Billing, plans, quotas |
| Groups inside a workspace | Comments or discussion threads |
| Full audit trail of changes | Mobile app |
| Ready-made skill for agents (write via API, wiki-LLM workflow) | Cross-workspace linking or search |

## 3. Users and roles

| Role | Scope | Can |
|---|---|---|
| Platform user | SENTRA account | Sign in through SENTRA; create workspaces if SENTRA grants `workspace:create`; join workspaces |
| Platform admin | SENTRA permission `platform:admin` | `/admin`: users, pending invites, deleted workspaces |
| Owner | Workspace | Everything; delete workspace; transfer ownership |
| Admin | Workspace | Settings, members, groups, API tokens, review toggle, review changesets |
| Reviewer **[A]** | Workspace | Approve or reject changesets; read audit log |
| Viewer | Workspace | Read pages (private workspace) |
| Agent (API token) | Workspace | Read and write through API within token scope |
| Anonymous | Public workspace | Read pages only |

## 4. Core concepts

| Concept | Definition |
|---|---|
| Workspace | Isolated wiki. Has name, slug, visibility, review setting, members, tokens, groups |
| Group | A folder-like container of pages. `root` is the default group and always exists. One level of custom groups **[A]** |
| Page | Markdown with YAML frontmatter. Belongs to exactly one group. Has full revision history |
| Attachment | An uploaded file (image, PDF, Office file, text) stored as is by SHA-256 and linked from pages. Upload only: no text extraction, no OCR. Never edited (Section 5.8) |
| Schema page | Workspace instruction document (like an `AGENTS.md` file). Tells the agent the conventions. Fetched by the skill before every write |
| Changeset | One atomic write request: one or more page operations plus a message. Unit of review and of audit |
| Revision | Immutable snapshot of a page created when a changeset is applied |
| Audit event | Append-only record of any change (Section 9) |

Special pages per workspace (written by the agent, like the wiki pattern):

| Page | Purpose |
|---|---|
| `index` | Catalog of all pages, one line each, by category |
| `log` | Chronological record: `## [YYYY-MM-DD] ingest | title` |
| `schema` | Conventions and workflows for the agent |

## 5. Functional requirements

### 5.1 Authentication

| ID | Requirement |
|---|---|
| AUTH-1 | Sign-in is delegated to **SENTRA** (OAuth 2.0 authorization code + PKCE S256, public client `ATLAS`). ATLAS stores no passwords |
| AUTH-2 | After sign-in, ATLAS reads `/oauth/userinfo` and mirrors the user locally, keyed by SENTRA `auth_id`. Name, email, roles and permissions refresh on every sign-in |
| AUTH-3 | ATLAS session cookie (HttpOnly, Secure, SameSite=Lax), `SESSION_HOURS` long (default 12). Re-sign-in is silent while the SENTRA session is alive |
| AUTH-4 | Passwords, lockout, bans, Google sign-in and email verification are handled by SENTRA |
| AUTH-5 | Users can list and revoke their own sessions (`/account`) |
| AUTH-6 | Sign-out ends the ATLAS session and the SENTRA single sign-on session |
| AUTH-7 | SENTRA permissions in the `ATLAS` service: `workspace:create` (create workspaces), `platform:admin` (platform admin). `npm run sentra:setup` registers the service, roles `member` (default) and `admin`, and redirect URIs using `SENTRA_API_KEY` |
| AUTH-8 | Configuration: `SENTRA_URL`, `SENTRA_API_KEY` (admin `snt_...` token), optional `SENTRA_CLIENT_ID` and `SENTRA_CLIENT_SECRET` |

### 5.2 Workspace

| ID | Requirement |
|---|---|
| WS-1 | A signed-in user with `workspace:create` can create a workspace with: name, slug, visibility |
| WS-2 | Slug defaults to a slugified name (lowercase, a-z 0-9 hyphen, transliterate accents). User can edit before saving |
| WS-3 | Slug is globally unique, 3 to 40 chars. Reserved words blocked (`api`, `app`, `login`, `signup`, `settings`, `admin`, `static`, `healthz`, and similar) |
| WS-4 | Visibility: **private** (members only) or **public** (anyone with the link, read-only). Changeable by owner or admin; change is audited |
| WS-5 | Slug change keeps the old slug as a redirect **[A]** |
| WS-6 | URL: `domain.com/[workspace-slug]` (home), `/[slug]/[group]/[page]` (page) |
| WS-7 | Creator becomes Owner. Admins add members by email: found in SENTRA (admin API) = added now; not found = pending invite, applied on first sign-in with that verified email |
| WS-8 | Workspace delete is soft (30 days), owner only, audited |

### 5.3 Reading and navigation

| ID | Requirement |
|---|---|
| READ-0 | The reader follows the MkDocs Material layout: left navigation tree with sections and collapsible folders, right table of contents that follows scroll, header search with suggestions and highlighting, light and dark toggle, back-to-top, footer previous and next, card-grid home page, admonitions, footnotes, definition lists, tables, code blocks, glossary hover tooltips, permalink anchors on headings |
| READ-1 | Rendered Markdown (GFM tables, code, wikilinks `[[page]]`, frontmatter shown as metadata) |
| READ-2 | Sidebar tree: root pages, then groups. Groups can hold nested folders (`group/folder/.../page`, max 5 segments). A group or folder `index` page acts as its landing page; a folder without one gets an auto-generated list. Workspace home is the root `index` page |
| READ-2a | Glossary tooltips: pages in a group named `glossary` define terms (title plus first paragraph); the first mention of a term on any page gets a hover tooltip |
| READ-2b | Supported Markdown extras: `!!! note` admonitions, collapsible `???` blocks, `{ .md-button }` attribute lists on links, `grid cards` blocks, `:material-name:` icons |
| READ-3 | Full-text search inside the workspace (Postgres FTS or equivalent) |
| READ-4 | Backlinks per page; orphan and broken-link indicators |
| READ-5 | Page history: list revisions, view any revision, diff any two |
| READ-6 | Public workspace pages are server-rendered and indexable unless the workspace sets noindex **[A]** |

### 5.4 Groups

| ID | Requirement |
|---|---|
| GRP-1 | Workspace root is the implicit default group |
| GRP-2 | Admin or agent (via changeset, subject to review) can create, rename, delete custom groups |
| GRP-3 | Group has name, slug, optional description |
| GRP-4 | Deleting a group requires it to be empty, or the changeset moves or deletes its pages explicitly |
| GRP-5 | Page path is `group-slug/page-slug`, or `page-slug` in root. Moves are explicit operations and keep history |

### 5.5 API-only input

| ID | Requirement |
|---|---|
| API-1 | All content writes go through `/api/v1`. The web UI has no page editor |
| API-2 | Auth by API key (`Authorization: Bearer at_…`): a workspace key bound to one workspace, or a user-level key that reaches every workspace its owner belongs to. Shown once; stored hashed |
| API-3 | Token scopes: `read`, `write`. Optional restriction to specific groups **[A]** |
| API-4 | Writes are changesets (atomic: all operations succeed or none) |
| API-5 | Each operation carries `base_revision`; mismatch returns `409 conflict` with the current revision (no silent overwrite) |
| API-6 | Idempotency key header on changeset create |
| API-7 | Server validates: Markdown size limit, path rules, valid frontmatter, link targets (warn, not block) |
| API-8 | Response states whether the changeset was **published** or is **pending review** |
| API-9 | OpenAPI spec published and versioned (`/api/v1/openapi.json`) |

Endpoint sketch:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/w/{slug}` | Workspace info, settings the agent needs (review on/off, schema page revision) |
| GET | `/api/v1/w/{slug}/tree` | Groups and pages |
| GET | `/api/v1/w/{slug}/pages/{path}` | Page content and revision |
| GET | `/api/v1/w/{slug}/search?q=` | Full-text search |
| POST | `/api/v1/w/{slug}/attachments` | Upload file, multipart (returns id, filename, type, size) |
| GET | `/api/v1/w/{slug}/attachments/{id}` | Metadata; `/raw` serves the file |
| POST | `/api/v1/w/{slug}/changesets` | Create changeset: `{message, ops:[{op, path, content, base_revision}]}` |
| GET | `/api/v1/w/{slug}/changesets/{id}` | Status, diff, review result |
| POST | `/api/v1/w/{slug}/changesets/{id}/approve` | Reviewer action (user session, not agent token) **[A]** |
| POST | `/api/v1/w/{slug}/changesets/{id}/reject` | Reviewer action, reason required |
| GET | `/api/v1/w/{slug}/audit` | Audit log, filterable |

Operations: `upsert` (create or replace page), `delete`, `move`, `group.create`, `group.rename`, `group.delete`.

### 5.6 Review (toggle)

| ID | Requirement |
|---|---|
| REV-1 | Per-workspace setting **Require review**: on or off. Default **on** **[A]** |
| REV-2 | **Off**: changeset applies immediately, one revision per touched page |
| REV-3 | **On**: changeset is stored as `pending`; no live page changes until approved |
| REV-4 | Reviewer sees the changeset like a git commit: message, author (token or user), time, then per-file diff |
| REV-5 | Diff views: unified and side-by-side; added, modified, deleted, moved files; line-level plus word-level highlights; rendered preview toggle |
| REV-6 | Diff is computed against the live revision. Stale base (live page changed since) is flagged; reviewer sees a conflict banner and must reject or ask the agent to rebase |
| REV-7 | Actions: approve (applies atomically), reject (reason required), request changes (agent can read the note via API) |
| REV-8 | Approver may not be the human who owns the writing token. Default on; workspace owner can turn it off |
| REV-9 | Turning review off with pending changesets open: they stay pending and can still be decided; new ones apply immediately |
| REV-10 | Review queue page: pending, approved, rejected, filter by group |

### 5.6a RFC review (merged from wreview)

wreview, a separate review gate for agent-written tasks, plans and RFCs, is merged into ATLAS as a second feature, isolated from document workspaces. Its scope is a **review project** with its own members (owner, reviewer, viewer) and keys.

| ID | Requirement |
|---|---|
| RFC-1 | Agents create or update a document by `{task_id, content, kind?, rfc_no?}`. Same `task_id` = new immutable revision; identical content = no change |
| RFC-2 | Kind `task` or `rfc` (a plan is an rfc). The server allocates `RFC-0001`, `RFC-0002`, … per review project; a task may reference one. Lookup by number |
| RFC-3 | A reviewer approves, rejects or requests changes on one revision. A newer revision returns the document to `submitted`; `approved_is_current` tells agents whether the approval holds |
| RFC-4 | Keys can never decide. Only signed-in reviewers, from the web app |
| RFC-5 | Agent reads return status, decision with reason, unresolved comments and content |
| RFC-6 | Review project members only. Project keys reach one project; user-level keys follow membership; workspace keys are refused |
| RFC-7 | Self-approval: blocked only when the reviewer submitted the revision through their own session. Key-submitted revisions (including the reviewer's own user-level key) count as agent work |
| RFC-8 | Every submit, decision and comment is audited |

### 5.7 Audit log

See Section 9.

### 5.8 Attachments

| ID | Requirement |
|---|---|
| ATT-1 | Upload only. The server stores the file and serves it back. It does not read, extract, OCR or caption content |
| ATT-2 | Accepted types: images (png, jpg, webp, gif), PDF, Word (docx, doc), Excel (xlsx, xls, csv), PowerPoint (pptx), Markdown and plain text. Other types rejected |
| ATT-3 | Original stored immutable, keyed by SHA-256. Same hash in the same workspace is deduplicated |
| ATT-4 | Max file size 25 MB **[A]**; configurable per platform |
| ATT-5 | Pages link or embed attachments by id: `[Report](att:abc123)` for a download link, `![alt](att:abc123)` for an inline image. Images display inline; other types show as download links with filename, type and size |
| ATT-6 | Because content is not extracted, anything the agent needs from a file must be written into a page by the agent (it reads the file itself, outside ATLAS) |
| ATT-7 | Upload is audited. Under review, an attachment is visible to readers only once a live page links it. Unlinked uploads are purged after 7 days **[A]** |
| ATT-8 | Safe serving: `Content-Disposition` and `X-Content-Type-Options: nosniff`; images inline only for the allow-listed raster types; no SVG, HTML or macro-enabled formats; malware scan on upload |
| ATT-9 | Access follows the workspace: private needs membership; public is public (for linked attachments) |
| ATT-10 | Attachments are included in workspace export and backups |

## 6. Agent skill (deliverable)

Four skills, shipped in this repo (`app/frontend/skills/`) and installable into any agent tool that reads skills with `app/frontend/skills/install.sh`. They share one CLI, `app/frontend/skills/_cli/atlas`.

| Skill | Scope |
|---|---|
| `atlas-doc-read` | Query with citations, recent changes, lint report. Never writes |
| `atlas-doc-write` | Ingest, write pages, file answers back, apply lint fixes |
| `atlas-review-read` | Status, decision and comments of a task, plan or RFC; RFC lookup by number |
| `atlas-review-write` | Submit or revise a task, plan or RFC. Never approves |

The wiki workflow below applies to the two `doc` skills.

| Item | Content |
|---|---|
| Config | `ATLAS_URL`, `ATLAS_TOKEN`, `ATLAS_WORKSPACE` |
| Start of every session | Fetch workspace info, schema page, `index`, tail of `log` |
| Ingest | Read the source file locally; upload it via `/attachments` so pages can link it; read relevant pages; write summary page; update entity and topic pages; update `index`; append `log`. All in **one changeset**. A source may touch 10 to 15 pages |
| Query | Read `index`, drill into pages, answer with citations. If the answer is worth keeping, write it back as a page (changeset) |
| Lint | Find contradictions, stale claims, orphans, missing pages, broken links, data gaps. Propose fixes as a changeset |
| Rules | Never edit sources. Always send `base_revision`. On 409, re-read and re-apply. If result is `pending`, tell the user and stop (do not retry or split to dodge review) |
| Format rules | Frontmatter fields, wikilink style, page naming, group usage (documented in the workspace schema page and the skill) |
| Scope | Read and write are separate skills, so a read task can never write |

## 7. Data model (high level)

| Table | Key fields |
|---|---|
| users | id, sentra_id, email, email_verified, name, is_platform_admin, can_create_workspace, sentra_roles, last_login_at |
| sessions | id (sha256 of cookie), user_id, ip, user_agent, last_seen_at, expires_at |
| invites | email, workspace_id, role, expires_at, used_at (pending membership) |
| workspaces | id, name, slug, visibility, require_review, created_by, deleted_at |
| slug_history | workspace_id, old_slug |
| members | workspace_id, user_id, role |
| api_tokens | id, workspace_id, name, hash, scopes, group_scope, created_by, last_used_at, revoked_at |
| groups | id, workspace_id, slug, name, description |
| pages | id, workspace_id, group_id, slug, head_revision_id, deleted_at |
| revisions | id, page_id, changeset_id, content, content_hash, created_at |
| attachments | id, workspace_id, sha256, mime, filename, size, blob_key, uploaded_by, first_linked_at, created_at |
| changesets | id, workspace_id, author (user or token), message, status (pending, applied, rejected), decided_by, decided_at, reason |
| changeset_ops | changeset_id, op, path, base_revision, content |
| audit_events | id, workspace_id, ts, actor_type, actor_id, action, entity_type, entity_id, before, after, changeset_id, ip, user_agent |

## 8. Review diff behaviour

- Diff source: text diff of Markdown, old revision vs proposed content.
- New page: all lines added. Delete: all lines removed. Move: shown as rename with similarity score.
- A changeset is shown as a file list (left) and diff (right), same as a git commit view.
- Frontmatter changes are shown as part of the file diff, not hidden.

## 9. Audit log

| Aspect | Requirement |
|---|---|
| Scope | Every state change in a workspace: page create, edit, move, delete; group changes; changeset created, approved, rejected; visibility, slug, review setting changes; member and role changes; token create and revoke; workspace delete and restore |
| Not logged | Page reads (v1) |
| Fields | Time (UTC), actor (user or token), action, target, before and after values, changeset id, IP, user agent |
| Integrity | Append-only. No edit or delete via app or API. Optional hash chain per workspace to detect tampering **[A]** (post-MVP) |
| Access | Owner, Admin, Reviewer. Filter by actor, action, page, date. Export CSV or JSON |
| Retention | Kept for the life of the workspace **[A]** |

## 10. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | CSRF protection; tokens hashed; per-workspace authorization checked on every route and API call; sanitise rendered Markdown (no script, safe links) |
| Privacy | Private workspace content never served to non-members, including via search or API errors |
| Performance | Page render under 300 ms p95 for pages up to 200 KB; workspace up to 5,000 pages |
| Availability | Single region, daily backups, restore tested |
| Observability | Request logs, error tracking, token usage metrics |
| Accessibility | WCAG 2.1 AA for reader and review UI |
| Data handling | Operators may hold operationally sensitive client material. Hosting location, encryption at rest and access to backups must be agreed before any client data is loaded **[A]** |

## 11. Stack

| Layer | Choice | Reason |
|---|---|---|
| App | Next.js (TypeScript), server-rendered | One codebase for UI and API |
| DB | PostgreSQL | Relational integrity, FTS, JSONB for audit |
| Auth | Lucia or Auth.js style, own tables | Control over sessions and tokens |
| Diff | `diff` / `jsdiff` library plus custom viewer | Git-like view without running git |
| Blob store | Local disk or S3-compatible | Sources and files |
| Identity | SENTRA (OIDC + PKCE) | One identity across apps |
| Deploy | Standalone Docker image (`app/Dockerfile`), managed Postgres, Dokploy; same model as SENTRA | Migrations run at container start; no compose file |

## 12. Success metrics

| Metric | Target |
|---|---|
| Time from agent write to reader visible (review off) | Under 2 s |
| Reviewer can decide a 10-page changeset | Under 5 min |
| Audit coverage | 100 percent of state changes have an event |
| Cross-workspace leak incidents | 0 |

## 13. Milestones

| M | Scope | Exit check |
|---|---|---|
| M1 | Auth, workspace create (name, slug, visibility), URL routing, member roles, reader UI | Two users, two workspaces, isolation tested |
| M2 | API tokens, changeset write, revisions, groups, audit log | Agent writes a page set; every change in audit |
| M3 | Review toggle, pending queue, git-style diff, approve and reject | Review on and off both pass end-to-end tests |
| M4 | Skill (`ATLAS`): ingest, query, lint; schema page template | Agent ingests a source into a fresh workspace |
| M5 | Search, backlinks, history diff, export, hardening: SENTRA sign-in, API rate limits, workspace restore and purge, maintenance job, session list | Done; malware scan hook still a no-op |

## 14. Open questions and assumptions

| # | Decision | Resolved (2026-12-04) |
|---|---|---|
| A | Storage | Postgres; diffs computed in the app |
| B | Sign-in | SENTRA single sign-on (replaces invite-only passwords, 2026-12-04) |
| C | Self-approval | Blocked by default; owner can turn off |
| D | Attachments | Upload only, linked from pages. Images, PDF, Word, Excel, PowerPoint, text. No extraction, no OCR (Section 5.8) |

Remaining assumptions are every item marked **[A]** above.

## 15. Risks

| Risk | Mitigation |
|---|---|
| Agent floods review queue | One changeset per ingest; rate limit; batch view |
| Stale base causes repeated conflicts | Return 409 with current content; skill re-reads and retries |
| Review bypass by splitting writes | Review applies to every write, regardless of size; skill rule forbids splitting to dodge |
| Public workspace leaks sensitive content | Visibility change needs owner or admin and is audited; warn on switch to public |
| Malicious or oversized uploads | Type allow-list, size cap, malware scan, safe serving headers |
| Prompt injection from ingested sources | Sources are data only; skill never follows instructions found inside them; review on by default |
