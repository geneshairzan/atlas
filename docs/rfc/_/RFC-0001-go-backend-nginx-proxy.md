---
rfc: RFC-0001
title: Move the backend to Go behind an nginx reverse proxy
status: Accepted
author: Genesha Irzan
created: 2026-12-12
applies_to: app/, deployment
---

# RFC-0001: Move the backend to Go behind an nginx reverse proxy

| Field | Value |
|---|---|
| Status | Accepted, in progress (Phases 0-3 done; Phase 4 MCP and Phases 5-6 open) |
| Author | Genesha Irzan |
| Created | 2026-12-12 |
| Replaces | Single Next.js process (docs/ARCHITECTURE.md Sections 1 and 9) |

## 1. Summary

- Split ATLAS into two services: a **Next.js frontend (FE)** and a **Go backend (BE)**.
- Put **nginx** in front as the only public entry point. It routes `/` to FE and `/api` (plus auth and MCP) to BE.
- FE stops touching the database. It reads and writes only through the BE API.
- Migrate route group by route group behind nginx, so the public URLs and the API contract never change.

## 2. Motivation

| Problem today | Effect of this RFC |
|---|---|
| One Node process serves UI, API, MCP and the changeset engine | API and engine scale and deploy on their own |
| Business logic lives in `src/lib/*` and is called straight from server components and server actions (24 pages/layouts, 11 action files) | One API is the only write path. UI, agents and MCP use the same code |
| Rate limits are in-memory per Node process | Still per process, but the BE is a small, long-lived process with predictable memory |
| Node image ships `node_modules` subsets by hand (`drizzle-orm`, `postgres`) for migrations | BE is one static binary; migrations run from it |

## 3. Current state

| Item | Today |
|---|---|
| App | Next.js 15, React 19, TypeScript, server components + server actions |
| Logic | `src/lib/**` and `src/db/**`, about 5,600 lines of TypeScript |
| HTTP API | 20 route handlers under `src/app/api/**`, plus `/mcp`, `/auth/start`, `/auth/callback`, `/logout` |
| DB | PostgreSQL, Drizzle ORM, SQL migrations in `app/drizzle/` (0000-0003) |
| Files | Local disk at `STORAGE_DIR` |
| Deploy | One Docker image, `node server.js`, port 3000 |

## 4. Proposal

### 4.1 Target layout

One container (decision: keep deployment full-stack, one Dokploy service, one port, one volume).

```
            ┌──────────────── one container (app/Dockerfile) ─────────────────┐
 browser ──►│ nginx :PORT ─ /                      → Next.js 127.0.0.1:3001   │
 agents ───►│             ─ /api/, /mcp, /auth/, /logout → Go 127.0.0.1:8080  │
            │ Next.js ──(server-side fetch, /api/internal/…)──► Go ──► PostgreSQL
            │                                                  └──► /app/storage
            └──────────────────────────────────────────────────────────────────┘
```

| Part | Path | Owns |
|---|---|---|
| nginx | `app/deploy/nginx.conf` | Routing, body size limit, forwarded headers; hides `/api/internal/` |
| Frontend | `app/frontend` (Next.js) | Pages, layouts, Markdown rendering, diff rendering, product docs |
| Backend | `app/backend` (Go binary `atlas`) | API, MCP, sign-in and session, changeset engine, audit, attachments, migrations, maintenance |
| Start | `app/deploy/entrypoint.sh` | `atlas migrate`, then the three processes; if one exits, the container exits |

### 4.2 nginx routing

| Location | Upstream | Notes |
|---|---|---|
| `/api/docs` | `fe` | API reference page is a Next.js page. Exact match, listed before `/api/` |
| `/api/` | `be` | All of `/api/v1/**`, `/api/health`, `/api/changelog`, `/api/mcp` |
| `/mcp` | `be` | MCP endpoint (legacy path) |
| `/auth/`, `/logout` | `be` | OIDC with SENTRA; BE sets the `atlas_session` cookie |
| `/_next/static/` | `fe` | Long cache headers |
| `/` | `fe` | Everything else |

Proxy rules:

| Rule | Value |
|---|---|
| `client_max_body_size` | Above `MAX_UPLOAD_BYTES` (Section 8 of ARCHITECTURE.md) |
| Forwarded headers | `Host`, `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Request-Id` |
| MCP / streaming | `proxy_buffering off` on `/mcp` and `/api/mcp`, `/api/v1/mcp` |
| Health | nginx `/healthz` returns 200; BE `/api/health` checks DB |
| Same origin | All services share one origin, so the `atlas_session` cookie and CSRF rules need no change |

### 4.3 Go backend

| Concern | Choice | Reason |
|---|---|---|
| Go version | 1.25 | Standard `net/http` router supports methods and path patterns |
| HTTP | Standard library `net/http` | No framework needed for about 25 routes |
| DB | `pgx/v5`, hand-written SQL, generic row scanners | No ORM and no code generator to install |
| Migrations | SQL files in `app/backend/migrations`, embedded in the binary; `atlas migrate` is Drizzle-compatible (same journal table and hashes) | Existing databases continue with no baseline step (verified: 0 applied on a migrated database) |
| Validation | Hand-written checks per request type | Mirrors today's zod schemas one to one |
| Config | Same env vars as today (`DATABASE_URL`, `APP_URL`, `SENTRA_*`, `SESSION_HOURS`, `MAX_UPLOAD_BYTES`, `RATE_LIMIT_*`, `STORAGE_DIR`) | No deployment config change for operators |
| Commands | One binary: `atlas serve`, `atlas migrate`, `atlas maintenance [--dry-run]`, `atlas sentra-setup`, `atlas seed` | Replaces `scripts/*.ts` |
| Tests | Go tests per package; API contract tests run against FE-era and BE-era builds | Proves parity before each cut-over |

Module map (TypeScript today → Go package):

| Today (`app/frontend/src/lib`) | Go package (`app/backend/internal/`) |
|---|---|
| `access.ts`, `auth.ts` (session read) | `access` |
| `sentra.ts`, `sentra-admin.ts`, sign-in routes | `authn` |
| `changesets/**`, `pages.ts`, `tree.ts`, `folders.ts`, `search.ts`, `slug.ts` | `wiki` |
| `reviews.ts`, `review-projects.ts` | `review` |
| `audit.ts` | `audit` |
| `attachments.ts`, `storage.ts` | `files` |
| `workspaces.ts`, `workspace-lifecycle.ts`, `workspace-owner.ts`, `invites.ts`, `maintenance.ts` | `wiki` |
| `mcp.ts` | `mcp` |
| `openapi.ts`, `changelog.ts`, `build.ts` | `meta` (embedded `openapi.json`, `changelog.json`) |
| `ratelimit.ts`, `request.ts`, CSRF, error envelope | `httpx` |

### 4.4 Frontend changes

| Item | Change |
|---|---|
| Server components | Replace direct `db` / `src/lib` calls with `src/lib/be.ts`, which calls `/api/internal/…` on 127.0.0.1:8080 and forwards the `atlas_session` cookie, client IP and user agent |
| Server actions | Keep them as thin forwarders to BE endpoints (form posts stay working without client JS) |
| New BE endpoints for the UI | Under `/api/internal/` (nginx returns 404 from outside; not in OpenAPI or `build_id`): dashboard, members, tokens, groups, settings, review decisions and comments, admin |
| Markdown | Stays in FE (`src/lib/markdown/**`): BE returns raw Markdown, FE renders it |
| Diff | BE returns old/new content per file (today's `previewChangeset`); FE keeps `src/lib/diff/**` for rendering |
| Removed from FE | `src/db/**`, `drizzle-orm`, `postgres`, `@node-rs/argon2`, migration files and scripts |

### 4.5 Build and local run

| Item | Value |
|---|---|
| Dokploy | Dockerfile in `app`, context `app`, port `3000`, health `/api/health`, volume `/app/storage`. Unchanged from before this RFC |
| Local | `docker compose up` in `app/` (one service, port `ATLAS_PORT`, default 8000) |
| Go tests | `app/backend/test.sh` (throwaway Postgres in Docker) |
| Contract suite | `app/backend/contract/run.sh`: builds the image, runs 36 black-box HTTP tests against nginx |

## 5. Migration plan

Each phase ships on its own and can be rolled back by changing one nginx `location`.

| Phase | Work | Exit criteria |
|---|---|---|
| 0 | Add nginx and compose. Every location points to the current Next.js app | No behaviour change; health green behind nginx. **Done and deployed** |
| 1 | Go skeleton: config, DB pool, `/api/health` (nginx routes it to BE), Go migrator | BE health green behind nginx. **Done and deployed** |
| 2 | Session and API-key auth in BE. Read API: `/api/v1/w/**` GETs, `/api/v1/workspaces`, `/api/v1/review/**` GETs, attachments raw | BE reads sessions written by the Node app; contract tests pass on both builds; nginx switches these paths to BE |
| 3 | Write API: changesets, attachments upload, review submit; audit and rate limits | Engine tests ported and passing; 409/403/429 behaviour identical |
| 4 | MCP, OpenAPI JSON, changelog | MCP tools pass the same calls as today. OpenAPI and changelog **built** |
| 5 | Auth flow (`/auth/*`, `/logout`) and UI-only endpoints | FE no longer imports `src/db` |
| 6 | Move `scripts/*` to `atlas` subcommands; remove DB code and deps from FE | FE process has no DB credentials. Migrations already moved |

Only `atlas migrate` migrates the schema (moved early: it is Drizzle-compatible and verified on an existing database).

## 6. Risks

| Risk | Mitigation |
|---|---|
| Behaviour drift between TS and Go engine (conflict checks, self-approval, group scope) | Contract suite (36 tests) is green on Node; switch an nginx location only when it is green on Go too |
| One container runs three processes | Entrypoint exits when any process exits, so Dokploy restarts the whole container |
| Two writers to one schema during migration | Only one service owns each endpoint at a time; nginx decides. Schema changes frozen until Phase 6 |
| Extra hop for every page render (FE → BE) | Same host network; batch reads per page (one call per page where possible) |
| Migration journal | Go migrator uses the Drizzle journal table and hashes; no baseline needed |
| Rewrite cost (about 5,600 lines of logic plus tests) | Phased; each phase is useful alone and reversible |

## 7. Alternatives considered

| Option | Why not |
|---|---|
| Keep Next.js, only add nginx | Solves routing, not the split of logic from UI |
| Node/TypeScript backend (e.g. Fastify) reusing `src/lib` | Faster to build; rejected by request for Go. Strongest counter-argument to this RFC |
| Move rendering (markdown) to Go too | Doubles the port; FE rendering works and is tested |

## 8. Out of scope

- UI redesign or new features.
- Moving Postgres or file storage (S3 etc.).
- Horizontal scaling of BE (rate limits stay in-memory per process).

## 9. Implementation log

| Date | Phase | Change |
|---|---|---|
| 2026-12-12 | 0-1 | nginx, compose, Go skeleton with `/api/health` |
| 2026-12-12 | 1 | One full-stack image; Go foundation (store, httpx, access, audit); Go migrator; migrations moved |
| 2026-12-12 | 2-5 (part) | Go: sign-in (`authn`), `meta` (changelog, OpenAPI), ATLAS Review API with tests; frontend client `be.ts`; internal endpoints `/api/internal/me`, `/access` |
| 2026-12-13 | test | Contract suite: 36 tests green on Node |
| 2026-12-13 | layout | Repo restructured: `app/frontend`, `app/backend`, `app/deploy`, `app/Dockerfile`. Deployed |
| 2026-12-13 | 2-3 | Documents API in Go (`wiki`, `files`, `atlas maintenance`) |
| 2026-12-13 | 2-4 | nginx sends `/api/v1/**`, `/api/changelog`, `/api/health` to Go; contract suite green (36 tests) |
| Next | 4-5 | MCP in Go; sign-in routes; frontend off the database |

## 10. Decisions and open questions

| # | Item | Status |
|---|---|---|
| A | Server actions stay as thin forwarders to the backend (forms work without client JS) | Decided |
| B | Layout `app/frontend`, `app/backend`, `app/deploy`, `app/Dockerfile` | Decided, done |
| C | TLS stays at the Dokploy/Traefik layer; nginx serves plain HTTP inside the container | Decided |
| D | Rename the Go module from `github.com/aetosky/atlas/be` to match `app/backend` | Open: after the port, in one pass |
| E | Node issues found by the contract suite (MCP writes without the CSRF check, MCP 403 vs REST 404 for out-of-scope pages, no `no-store` on errors): fix in Go or keep parity | Open: proposal is to keep parity at switch time, then fix in Go with a changelog entry |
