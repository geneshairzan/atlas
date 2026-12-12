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
| Status | Accepted (Phases 0-1 done) |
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

```
                ┌──────────── nginx :80/:443 ────────────┐
 browser ──────►│ /            → fe:3000  (Next.js)      │
 agents/MCP ───►│ /api/        → be:8080  (Go)           │
                │ /mcp, /auth/, /logout → be:8080        │
                └────────────────────────────────────────┘
                     fe ──(server-side fetch)──► be ──► PostgreSQL
                                                  └──► /storage volume
```

| Service | Image | Owns |
|---|---|---|
| `nginx` | `nginx:1.29-alpine` + `deploy/nginx.conf` | TLS (or upstream proxy does it), routing, body size limit, headers |
| `fe` | Existing Next.js standalone image, logic removed | Pages, layouts, markdown rendering, diff rendering, product docs |
| `be` | New Go binary, distroless or alpine | API, MCP, auth/session, changeset engine, audit, attachments, migrations, maintenance |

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
| DB | `pgx/v5` + `sqlc` | Typed queries from plain SQL; no ORM |
| Migrations | Keep the existing SQL files in `app/drizzle/`, move them to `be/migrations/`, run with `goose` | Same schema; the baseline is migration 0003 |
| Validation | Hand-written checks per request type | Mirrors today's zod schemas one to one |
| Config | Same env vars as today (`DATABASE_URL`, `APP_URL`, `SENTRA_*`, `SESSION_HOURS`, `MAX_UPLOAD_BYTES`, `RATE_LIMIT_*`, `STORAGE_DIR`) | No deployment config change for operators |
| Commands | One binary: `atlas serve`, `atlas migrate`, `atlas maintenance [--dry-run]`, `atlas sentra-setup`, `atlas seed` | Replaces `scripts/*.ts` |
| Tests | Go tests per package; API contract tests run against FE-era and BE-era builds | Proves parity before each cut-over |

Module map (TypeScript today → Go package):

| Today (`app/src/lib`) | Go package |
|---|---|
| `access.ts`, `auth.ts`, `sentra.ts`, `sentra-admin.ts`, `usernames.ts` | `internal/auth` |
| `changesets/**`, `pages.ts`, `tree.ts`, `folders.ts`, `search.ts` | `internal/wiki` |
| `reviews.ts`, `review-projects.ts` | `internal/review` |
| `audit.ts` | `internal/audit` |
| `attachments.ts`, `storage.ts` | `internal/files` |
| `workspaces.ts`, `workspace-lifecycle.ts`, `workspace-owner.ts`, `invites.ts`, `maintenance.ts` | `internal/workspace` |
| `mcp.ts`, `openapi.ts` | `internal/mcp`, `internal/api` |
| `ratelimit.ts`, `crypto.ts`, `slug.ts`, `request.ts` | `internal/platform` |

### 4.4 Frontend changes

| Item | Change |
|---|---|
| Server components | Replace direct `db` / `src/lib` calls with a typed `api` client that calls `http://be:8080` and forwards the `atlas_session` cookie |
| Server actions | Keep them as thin forwarders to BE endpoints (form posts stay working without client JS) |
| New BE endpoints for the UI | Dashboard, members, tokens, groups, settings, review decisions and comments, admin. These exist only as server actions today |
| Markdown | Stays in FE (`src/lib/markdown/**`): BE returns raw Markdown, FE renders it |
| Diff | BE returns old/new content per file (today's `previewChangeset`); FE keeps `src/lib/diff/**` for rendering |
| Removed from FE | `src/db/**`, `drizzle-orm`, `postgres`, `@node-rs/argon2`, migration files and scripts |

### 4.5 Compose

```yaml
services:
  nginx: { image: nginx:alpine, ports: ["80:80"], volumes: ["./deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro"], depends_on: [fe, be] }
  fe:    { build: ./app, environment: { BE_URL: http://be:8080 } }
  be:    { build: ./be, env_file: .env, volumes: ["storage:/storage"] }
volumes: { storage: {} }
```

Only `nginx` publishes a port. Postgres stays external (`DATABASE_URL`), as today.

## 5. Migration plan

Each phase ships on its own and can be rolled back by changing one nginx `location`.

| Phase | Work | Exit criteria |
|---|---|---|
| 0 | Add nginx and compose. Every location points to the current Next.js app | No behaviour change; health green behind nginx. **Done 2026-12-12** |
| 1 | Go skeleton in `be/`: config, DB pool, `/api/health` (nginx routes it to BE) | BE health green behind nginx. **Done 2026-12-12** |
| 2 | Session and API-key auth in BE. Read API: `/api/v1/w/**` GETs, `/api/v1/workspaces`, `/api/v1/review/**` GETs, attachments raw | BE reads sessions written by the Node app; contract tests pass on both builds; nginx switches these paths to BE |
| 3 | Write API: changesets, attachments upload, review submit; audit and rate limits | Engine tests ported and passing; 409/403/429 behaviour identical |
| 4 | MCP, OpenAPI JSON, changelog | MCP tools pass the same calls as today |
| 5 | Auth flow (`/auth/*`, `/logout`) and UI-only endpoints | FE no longer imports `src/db` |
| 6 | Move migrations and `scripts/*` to `atlas` subcommands; remove DB code and deps from FE | FE image has no DB credentials |

Migrations stay in the Node entrypoint until Phase 6, so only one service ever migrates the schema.

## 6. Risks

| Risk | Mitigation |
|---|---|
| Behaviour drift between TS and Go engine (conflict checks, self-approval, group scope) | Port `tests/engine/**` first; run contract tests against both builds before each switch |
| Two writers to one schema during migration | Only one service owns each endpoint at a time; nginx decides. Schema changes frozen until Phase 6 |
| Extra hop for every page render (FE → BE) | Same host network; batch reads per page (one call per page where possible) |
| Drizzle migration journal vs goose table | Baseline goose at 0003 on existing databases; new databases run all files |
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
| 2026-12-12 | 0-1 | `docker-compose.yml`, `deploy/nginx.conf`, `be/` (Go module, `cmd/atlas`, Dockerfile). Smoke test through nginx: `/`, `/login`, `/api/docs`, `/api/v1/openapi.json`, `/mcp` served by FE; `/api/health` served by BE with DB connected |

## 10. Open questions

| # | Question |
|---|---|
| A | Keep server actions as forwarders, or move UI writes to client-side `fetch` to BE? |
| B | Repository layout: `be/` next to `app/` (proposed), or rename `app/` to `fe/`? |
| C | TLS at nginx, or keep TLS at the Dokploy/Traefik layer and run nginx on plain HTTP? |
