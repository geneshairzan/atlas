# ATLAS

Multi-workspace knowledge system. Each workspace is a wiki written and maintained by an LLM agent through the API. People read, review and administer. A second, separate feature, ATLAS Review, holds tasks, plans and RFCs agents submit for a human decision, in review projects that do not depend on workspaces (formerly wreview).

| | |
|---|---|
| Product spec | [`../docs/PRD.md`](../docs/PRD.md) |
| Architecture and module contract | [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) |
| API reference | [`../docs/API.md`](../docs/API.md) |
| Agent skills | [`../../skills/`](../../skills/) (repo root): `atlas-doc-read`, `atlas-doc-write`, `atlas-review-read`, `atlas-review-write`, CLI in `skills/_cli/atlas` |
| Dev URL | http://localhost:3100 |

## How it works

| Concept | Summary |
|---|---|
| Workspace | `domain/<slug>`. Private (members) or public (read-only for anyone) |
| Group | Folder of pages. Root is the default |
| Page | Markdown with frontmatter. Full revision history |
| Attachment | Uploaded file, stored as is, linked with `att:<id>` |
| Changeset | One atomic write by an agent. Applied at once, or pending review |
| Review | Per-workspace toggle. Git-style diff; approve, reject or request changes |
| ATLAS Review | `/review/{project}`. Review projects with own members and keys; Markdown tasks, plans and RFCs; decisions bind to a revision. Code: `src/lib/reviews.ts`, `src/lib/review-projects.ts` |
| Audit log | Every state change, append-only |

## Sign-in

Identity comes from **SENTRA** (OIDC single sign-on). ATLAS stores no passwords.

| SENTRA (service `ATLAS`) | ATLAS effect |
|---|---|
| Any account that signs in | Gets role `member` (default) |
| Permission `workspace:create` | Can create workspaces (granted to `member` by default) |
| Permission `platform:admin` (role `admin`) | Opens `/admin` |

## Setup (local)

Needs Node 20+, a Postgres database and a running SENTRA.

```bash
npm install
cp .env.example .env          # set DATABASE_URL, SENTRA_URL, SENTRA_API_KEY
npm run db:migrate            # apply migrations
npm run sentra:setup          # register service, roles, permissions, redirect URIs in SENTRA
SEED_OWNER_EMAIL=you@example.com npm run db:seed   # optional demo workspace + write token
npm run dev                   # http://localhost:3100
```

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection |
| `APP_URL` | Public base URL (SENTRA redirect URIs, review links) |
| `SENTRA_URL` | SENTRA base URL |
| `SENTRA_API_KEY` | SENTRA admin token (`snt_...`): setup, member lookup by email, seed |
| `SENTRA_CLIENT_ID` | SENTRA service id (default `ATLAS`) |
| `SENTRA_CLIENT_SECRET` | Only when the SENTRA service has a client secret |
| `SESSION_HOURS` | ATLAS session length after sign-in (default 12) |
| `STORAGE_DIR` | Attachment files (default `./storage`) |
| `MAX_UPLOAD_BYTES` | Upload limit (default 25 MB) |
| `RATE_LIMIT_READ_PER_MIN`, `RATE_LIMIT_WRITE_PER_MIN` | API limits per token or IP (0 disables) |

## Deploy

Same model as SENTRA: one Docker image, a managed Postgres, no compose file.

| Step | Do |
|---|---|
| 1 | Create a Postgres database; copy its `DATABASE_URL` |
| 2 | Create an application from this repo: build type Dockerfile, context `app`, port `3000`, health path `/api/health` |
| 3 | Set the env vars above (`APP_URL` = the public HTTPS URL) |
| 4 | Mount a persistent volume at `/app/storage` |
| 5 | Run `npm run sentra:setup` once with the production env, so SENTRA knows the redirect URIs |
| 6 | Schedule `npm run maintenance` daily |

Migrations run at container start (`docker-entrypoint.sh`).

## Connect an agent

1. In the workspace: Settings, API tokens → create a token with `read` and `write`.
2. Install the skills from the repo root: `skills/install.sh --user` (or `--project <dir>`).
3. Set `ATLAS_URL=http://localhost:3100`, `ATLAS_TOKEN=at_…`, `ATLAS_WORKSPACE=<slug>` (documents and the workspace's review). `ATLAS_REVIEW_PROJECT=<project>` only for a standalone review project.
4. Check: `skills/_cli/atlas info` (from the repo root).
5. Install the default `schema` page from `src/lib/templates/schema-page.md` (the skill offers this on first run).

## Layout

| Path | Holds |
|---|---|
| `src/db/` | Drizzle schema and client |
| `src/lib/` | SENTRA sign-in, access, audit, changeset engine, attachments, markdown, diff |
| `src/app/` | Routes: home and auth, user dashboard (`[username]`), admin, reader (`w/[workspace]`), review and audit (`w/[workspace]/_/…`), API (`api/v1`), docs |
| `src/styles/` | Feature CSS (reader, diff, admin) |
| `skills/` | Four agent skills, shared `atlas` CLI (`_cli/`), installer, references |
| `scripts/` | Migrate, seed, SENTRA setup, maintenance |
| `storage/` | Attachment files (git-ignored) |
| `tests/` | vitest |

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Dev server |
| `npm run typecheck` | Type check |
| `npm test` | Tests |
| `npm run build` / `npm start` | Production build and serve |
