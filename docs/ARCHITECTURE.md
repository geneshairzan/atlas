# ATLAS: Architecture and build contract

| Field | Value |
|---|---|
| Author | Genesha Irzan |
| Applies to | `app/` |
| Source of truth for behaviour | `docs/PRD.md` |

## 1. Stack

| Layer | Choice |
|---|---|
| App | Next.js 15 App Router, TypeScript 5, React 19, server components + server actions |
| DB | PostgreSQL (any instance via `DATABASE_URL`), Drizzle ORM, SQL migrations in `app/backend/migrations/` |
| Identity | SENTRA (OIDC authorization code + PKCE). ATLAS keeps a local session (`at_session` cookie, sha256 in DB) |
| Deploy | Standalone Docker image, migrations at start, same model as SENTRA (Section 9) |
| Markdown | unified: remark-parse, remark-gfm, remark-directive, remark-rehype, rehype-sanitize, rehype-slug, rehype-autolink-headings |
| Diff | `diff` package (v9, own types) |
| Files | Local disk under `STORAGE_DIR` (`app/frontend/storage/` locally) |
| Dev URL | http://localhost:3100 |

Commands (run in `app/`):

| Command | Does |
|---|---|
| `npm run db:migrate` | Apply migrations (`drizzle/`) |
| `npm run db:generate` | Create a migration after a schema change |
| `npm run sentra:setup` | Register the ATLAS service, roles and permissions in SENTRA |
| `npm run maintenance` | Purge unlinked attachments and workspaces deleted more than 30 days ago |
| `npm run db:seed` | Demo workspace owned by `SEED_OWNER_EMAIL` (a SENTRA account) |
| `npm run dev` | Dev server on 3100 |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | vitest |

## 2. Foundation (already written, shared, do not rewrite)

| File | Exports |
|---|---|
| `src/db/schema.ts` | All tables and types. Schema changes: add only, then tell the integrator |
| `src/db/index.ts` | `db`, `Tx`, `schema` |
| `src/lib/auth.ts` | `createSession`, `destroySession`, `currentSessionId`, `getSessionUser`, `requireUser`, `safeNext`, `upsertUserFromSentra` |
| `src/lib/sentra.ts`, `src/lib/sentra-admin.ts` | `authorizeUrl`, `exchangeCode`, `userInfo`, `logoutUrl`, `deriveFlags`; admin API: `findSentraUserByEmail`, `adminFetch`, `sentraConfig` |
| `src/lib/access.ts` | `requireWorkspaceAccess(slug, {minRole, restPath})`, `findWorkspaceBySlug`, `getRole`, `roleAtLeast`, `authenticateApi(req, slug, scope)`, `tokenAllowsGroup`, `ApiError`, `apiErrorResponse`, `userActor`, `tokenActor` |
| `src/lib/usernames.ts` | Public handles for `/[username]`: generate on first sign-in, reserve route words, case-insensitive lookup |
| `src/lib/dashboard.ts` | `getDashboard(userId)`: workspaces, per-workspace counts, pending review queue and recent changesets |
| `src/lib/audit.ts` | `recordAudit(event, tx?)`, `Actor` |
| `src/lib/request.ts` | `requestMeta()`, `requestMetaFrom(req)` |
| `src/lib/crypto.ts` | `sha256`, `randomToken`, `newApiToken` (`at_…`) |
| `src/lib/slug.ts` | `slugify`, `validateWorkspaceSlug`, `validatePathSegment`, `parsePagePath`, `RESERVED_SLUGS` |
| `src/lib/tree.ts` | `getWorkspaceTree(workspaceId)` |
| `src/lib/pages.ts` | `getLivePage(workspaceId, path)` |
| `src/lib/search.ts` | `searchPages(workspaceId, q, limit)` |
| `src/app/layout.tsx`, `src/app/globals.css` | Root HTML, theme tokens (`--dn-*`), primitives (`.dn-btn`, `.dn-input`, `.dn-table`, `.dn-badge`, `.dn-banner`, `.dn-card`) |

Keys come in two shapes: a **workspace key** (`api_tokens.workspace_id`) is bound to one workspace and may be group-restricted; a **user key** (`api_tokens.user_id`) authenticates as its owner across every workspace the owner belongs to, and needs role `admin` or `owner` to write.

## 3. Routes

| URL | Owner |
|---|---|
| `/` (what ATLAS is + public workspaces), `/login`, `/auth/start`, `/auth/callback`, `/logout` (POST), `/account`, `/new`, `/admin`, `/api/health` | A |
| `/[username]` (user dashboard: workspaces, pending reviews, totals, recent activity) | A |
| `/w/[workspace]` and `/w/[workspace]/[...path]` (reader) | C |
| `/w/[workspace]/_/search`, `/w/[workspace]/_/history/[...path]` | C |
| `/w/[workspace]/_/settings`, `_/members`, `_/tokens`, `_/groups` | A |
| `/w/[workspace]/_/review`, `_/review/[number]`, `_/audit` | D |
| `/api/v1/**` except audit | B |
| `/api/v1/w/[slug]/audit` (+ export) | D |
| `/review`, `/review/[project]`, `/review/[project]/[taskId]`, `/review/[project]/settings`; `/api/v1/review/projects`, `/api/v1/review/[project]/items`, `items/[taskId]`, `rfcs/[number]` (ATLAS Review) | D |

Rules:
- On disk the system folder is `src/app/w/[workspace]/%5F/` (Next.js skips folders that start with `_`; `%5F` is the encoded form and serves `/w/[workspace]/_/…`). Never create `src/app/w/[workspace]/_/`.
- `_` is the reserved system segment inside a workspace. Group and page slugs match `^[a-z0-9]…`, so they never collide.
- Pages under `/w/[workspace]/_/…` render inside the C shell. They must work before C lands (the shell only wraps `children`).
- Private workspace without access: 404 (signed in) or login redirect (anonymous). Never reveal existence.

## 3a. ATLAS Review (merged from wreview)

ATLAS has two separate features: **Documents** (workspaces, pages, changeset review) and **Review** (tasks, plans, RFCs). Review has no foreign key to `workspaces`.

| Part | Where |
|---|---|
| Tables | `review_projects` (slug, name, rfc_seq, allow_self_approval), `review_members` (role owner/reviewer/viewer), `review_documents.project_id`, `review_revisions` (immutable bodies), `review_decisions`, `review_comments`; `api_tokens.review_project_id` for project keys. Migrations `0002_reviews.sql`, `0003_review_projects.sql` |
| Access | `src/lib/review-projects.ts`: project lookup, roles, `requireReviewAccess` (web), members, project keys. A project needs at least one owner |
| Logic | `src/lib/reviews.ts`: submit (upsert by task_id, row lock), load, list, decide (reviewer role, revision must be current, self-approval rule), comment, resolve. Audit rows have `workspace_id` null and the project slug in `after`/`before` |
| API | `src/app/api/v1/_lib/reviews.ts` (`reviewAuth`: project key, member's user-level key or session; workspace keys 403; anonymous 401; no access 404); routes under `api/v1/review`. Served by Go now (`app/backend/internal/review`), which adds `/api/v1/w/{slug}/review/...` for the workspace's linked project (`review_projects.workspace_id`, role from the `review_access` view). Submit only; no decision endpoint |
| MCP | `submit_review`, `get_review`, `get_rfc`, `list_reviews` in `src/lib/mcp.ts`, argument `project` |
| UI | `src/app/review/**` (platform top bar, not the workspace shell), server actions for decisions, comments and settings; `ReviewActions` reused with `sticky` and `comment` |
| Skills | Repo root `skills/atlas-review-read`, `skills/atlas-review-write`, `review` commands in `skills/_cli/atlas` (`ATLAS_WORKSPACE` / `-w` for a workspace's review, `ATLAS_REVIEW_PROJECT` / `-p` for a standalone project) |

`review`, `reviews` and `projects` are reserved slugs (top-level `/review` route). `settings` is a reserved task_id.

## 4. Content model

| Item | Rule |
|---|---|
| Page path | `slug` (root), `group/slug` or `group/folder/.../slug` (max 5 segments). Folders are path prefixes, not rows; `pages.group_id` is the first segment. `index` = landing page (root `index` = workspace home; `group/index` = section landing; `group/folder/index` = folder landing). A path cannot be both a page and a folder |
| Page title | frontmatter `title`, else first `# H1`, else slug humanized. Computed on apply, stored in `pages.title` and `revisions.title` |
| Frontmatter | YAML between `---` lines. Reader shows `tags`, `updated`, `sources` as metadata; strips it from the body |
| Wikilinks | `[[path]]` or `[[path|label]]`; path relative to workspace (`page`, `group/page`, `group/folder/page`) |
| Attachment link | `att:<uuid>` in link or image URL. Reader rewrites to `/api/v1/w/{slug}/attachments/{id}/raw` |
| Glossary | Group with slug `glossary`: each page is a term (title + first paragraph). Reader adds hover tooltips |
| Special pages | `index`, `log`, `schema` at root. Written by the agent like any page |

## 5. Changeset engine (owner B, consumed by A, D)

`src/lib/changesets/index.ts`:

```ts
export type OpInput =
  | { op: "upsert"; path: string; content: string; base_revision: string | null } // null = create (must not exist)
  | { op: "delete"; path: string; base_revision: string }
  | { op: "move"; path: string; new_path: string; base_revision: string }
  | { op: "group.create"; group: string; name: string; description?: string }
  | { op: "group.rename"; group: string; name?: string; description?: string; new_group?: string }
  | { op: "group.delete"; group: string };

export type SubmitInput = { message: string; ops: OpInput[]; idempotencyKey?: string };

export type SubmitResult = {
  changeset: Changeset;               // status "applied" or "pending"
  revisions: { path: string; revision_id: string; number: number }[]; // empty when pending
};

/** Validate, then apply now or store pending.
 *  Pending when workspace.requireReview AND actor is a key.
 *  Human members with role >= admin apply immediately (admin UI: groups). Others: 403.
 *  Throws ApiError: 400 invalid, 403 scope/group, 409 conflict (details: [{path, expected, current}]). */
export async function submitChangeset(ws: Workspace, actor: Actor, input: SubmitInput, meta?: RequestMeta, auth?: ApiAuth): Promise<SubmitResult>;

/** Reviewer >= "reviewer" role. Re-checks bases (409 stale). Blocks self-approval
 *  (reviewer owns the key) unless ws.allowSelfApproval. Applies atomically. */
export async function approveChangeset(ws: Workspace, reviewer: User, changesetId: string, meta?: RequestMeta): Promise<Changeset>;
export async function rejectChangeset(ws: Workspace, reviewer: User, changesetId: string, note: string, meta?: RequestMeta): Promise<Changeset>;
export async function requestChanges(ws: Workspace, reviewer: User, changesetId: string, note: string, meta?: RequestMeta): Promise<Changeset>;

export type FileChange = {
  seq: number;
  op: OpInput["op"];
  kind: "added" | "modified" | "deleted" | "moved" | "group";
  path: string | null; newPath: string | null; group: string | null;
  oldContent: string | null;          // live (or base for applied) content
  newContent: string | null;
  baseRevisionId: string | null;
  liveRevisionId: string | null;
  stale: boolean;                     // pending only: live head != base
  summary?: string;                   // for group ops
};
/** For pending: diff vs live. For applied: diff vs revision before. */
export async function previewChangeset(changesetId: string): Promise<FileChange[]>;
```

Apply rules: one transaction; one revision per touched page; `pages.headRevisionId` updated; attachments referenced by `att:` get `firstLinkedAt`; one audit event per op (`page.create|update|delete|move`, `group.*`) plus `changeset.create`, `changeset.apply`, `changeset.approve|reject|request_changes`, all with `changesetId`.

## 6. API (owner B; audit route owner D)

Base `/api/v1/w/{slug}`. JSON errors: `{error:{code,message,details}}`. Auth: `Authorization: Bearer at_…` or session cookie.

| Method | Path | Scope | Notes |
|---|---|---|---|
| GET | `` | read | `{name, slug, visibility, require_review, schema_revision, index_revision}` |
| GET | `/tree` | read | Groups and pages with `path`, `title`, `revision_id` |
| GET | `/pages/{path…}` | read | `{path, title, revision_id, number, content, updated_at}`; `?revision=` for old |
| GET | `/pages/{path…}/history` | read | Revisions list |
| GET | `/search?q=` | read | `searchPages` |
| POST | `/attachments` | write | multipart `file`; returns `{id, filename, mime, size, sha256, url, markdown}` |
| GET | `/attachments/{id}` | read | Metadata |
| GET | `/attachments/{id}/raw` | read | File bytes, safe headers |
| POST | `/changesets` | write | `SubmitInput` (snake_case: `message`, `ops`), header `Idempotency-Key` |
| GET | `/changesets?status=` | read | List |
| GET | `/changesets/{number}` | read | Status, decision note, `previewChangeset` |
| GET | `/audit` | (member >= reviewer, session or token with read) | Filters: actor, action, path, from, to; `?format=csv|json` export |
| GET | `/api/v1/openapi.json` | public | OpenAPI 3.1 (spec in `src/lib/openapi.ts`) |
| GET | `/api/docs` | public | API reference page rendered from the same spec |
| GET | `/docs/…` | public | Product docs: `src/content/docs/*.md` plus two skill references, prerendered at build (`src/lib/docs.ts`) |

## 7. Ownership (parallel build)

| Agent | Owns (only touch these) |
|---|---|
| A: Auth and admin | `src/app/(auth)/**`, `src/app/page.tsx`, `src/app/new/**`, `src/app/admin/**`, `src/app/w/[workspace]/_/{settings,members,tokens,groups}/**`, `src/lib/workspaces.ts`, `src/lib/invites.ts`, `src/styles/admin.css`, `scripts/seed.ts` |
| B: API and engine | `src/lib/changesets/**`, `src/lib/attachments.ts`, `src/lib/storage.ts`, `src/app/api/v1/**` (not `audit`), `scripts/purge-attachments.ts`, `tests/engine/**` |
| C: Reader | `src/app/w/[workspace]/layout.tsx`, `src/app/w/[workspace]/[[...path]]/**`, `src/app/w/[workspace]/_/{search,history}/**`, `src/lib/markdown/**`, `src/components/reader/**`, `src/styles/reader.css`, `tests/markdown/**` |
| D: Review and audit | `src/app/w/[workspace]/_/{review,audit}/**`, `src/app/api/v1/w/[slug]/audit/**`, `src/lib/diff/**`, `src/components/review/**`, `src/styles/diff.css`, `tests/diff/**` |
| E: Skill and docs | `skills/**`, `docs/API.md`, `app/README.md`, `src/lib/templates/schema-page.md` |

Shared rules for every agent:
- Do not edit files outside your ownership. Need a foundation change or a new dependency: do not install; list it in your final report.
- Every state change writes `recordAudit` in the same transaction.
- No vendor, model or tool attribution in code, comments, UI copy or docs.
- Never use the section sign; write "Section".
- Run `npm run typecheck` before reporting. Do not run `npm install`, `db:push` with destructive flags, or `next build` (integrator does).

## 8. Maintenance and limits

| Item | Rule |
|---|---|
| Daily job | `npm run maintenance` (cron, e.g. `15 3 * * *`). `--dry-run` lists without deleting |
| Job step 1 | Purge attachments no live page links, older than 7 days, not referenced by an open changeset (`attachment.purge`, system actor) |
| Job step 2 | Purge workspaces soft-deleted more than 30 days ago: all rows and attachment files no other workspace shares (`workspace.purge`, logged with `workspace_id` null) |
| Restore | `restoreWorkspace` in `src/lib/workspace-lifecycle.ts`: within 30 days, slug not taken. Platform admin UI calls it |
| Rate limits | In-memory, per process. Per token for token calls, per IP otherwise. `RATE_LIMIT_READ_PER_MIN` (600), `RATE_LIMIT_WRITE_PER_MIN` (120, POST changesets and attachments). `0` disables. Over budget: `429 rate_limited` with `Retry-After` and `X-RateLimit-*` |
| Token group scope | Applies to writes and reads: tree, pages, search, changesets (a changeset is visible only if every group it touches is in scope), workspace info (`schema` and `index` are root pages) |

## 9. Sign-in and deployment

Sign-in flow:

| Step | What happens |
|---|---|
| 1 | `/login` -> `/auth/start`: state + PKCE verifier in a 10-minute httpOnly cookie; redirect to `SENTRA_URL/oauth/authorize` (`provider=google` optional) |
| 2 | SENTRA signs the user in and redirects to `APP_URL/auth/callback?code&state` |
| 3 | Callback checks state, exchanges the code (`/oauth/token`), reads `/oauth/userinfo`, revokes the refresh token (not needed) |
| 4 | `upsertUserFromSentra`: local user keyed by `auth_id`; flags from permissions; pending invites applied for a verified email |
| 5 | ATLAS session cookie; audit `session.start` |
| Sign-out | POST `/logout`: delete session, audit `session.end`, redirect to SENTRA `/oauth/logout` |

Deployment (same model as SENTRA, for Dokploy or any Docker host):

| Item | Value |
|---|---|
| Build | `app/Dockerfile` (context `app`): one image with nginx, Next.js (`app/frontend`, `output: "standalone"`) and the Go API (`app/backend`) |
| Start | `app/deploy/entrypoint.sh`: `atlas migrate`, then the Go API (127.0.0.1:8080), Next.js (127.0.0.1:3001) and nginx (`PORT`) |
| Port / health | `PORT` (image default 3000), `GET /api/health` |
| Database | Managed Postgres, `DATABASE_URL` |
| Files | Persistent volume at `/app/storage` (`STORAGE_DIR`) |
| Env | `DATABASE_URL`, `APP_URL`, `SENTRA_URL`, `SENTRA_API_KEY`, `SENTRA_CLIENT_ID`, `SENTRA_CLIENT_SECRET` (optional), `SESSION_HOURS`, `MAX_UPLOAD_BYTES`, `RATE_LIMIT_*` |
| Once per environment | `npm run sentra:setup` (from a machine with the env set) |
| Daily | `npm run maintenance` (cron or scheduled task) |
| Proxy | Body limit above `MAX_UPLOAD_BYTES` |
| Layout (RFC-0001, in progress) | `app/frontend` (Next.js), `app/backend` (Go, migrations, contract suite), `app/deploy` (nginx, entrypoint). Local stack: `docker compose up` in `app/` (port `ATLAS_PORT`, default 8000) |
