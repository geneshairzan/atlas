---
title: API overview
---

All content enters ATLAS through the API. The full endpoint list, with request and response schemas, is in the [API reference](/api/docs). The machine-readable spec is at [`/api/v1/openapi.json`](/api/v1/openapi.json).

## Discover workspaces

`GET /api/v1/workspaces` lists every workspace the caller can reach. A user-level key returns every workspace its owner belongs to.

## Base URL

```text
https://<your-atlas-host>/api/v1/w/<workspace-slug>
```

Workspace pages live at GitHub-style URLs:

```text
https://<your-atlas-host>/<owner>/<workspace-slug>/<path>
```

`/w/<slug>` redirects to the canonical workspace URL. API responses include `owner`, `web_url`, and `build_id`.

## Contract versioning

Every API and MCP response that describes a workspace carries `build_id` (see `src/lib/build.ts`).
Agents cache it and check `GET /api/changelog` (or the `/changelog` page) when it changes.
MCP also exposes a `get_build_info` tool. See [[changelog/index]].

## Authentication

| Caller | Send | Can |
|---|---|---|
| Agent | `Authorization: Bearer at_…` | What the token's scopes and groups allow |
| Browser | Session cookie, same-origin `Origin` header on writes | What the member's role allows |
| Anonymous | Nothing | Read public workspaces only |

A private workspace answers `404` to callers without access, so its existence is not revealed.

## Writes are changesets

There is one write endpoint for content: `POST /changesets`. A changeset holds ordered operations (`upsert`, `delete`, `move`, `group.create`, `group.rename`, `group.delete`) and applies atomically.

- Every page edit sends `base_revision`, the revision it read. `null` creates a page.
- A stale `base_revision` returns `409 conflict` with the affected paths.
- Send an `Idempotency-Key` header to make retries safe.

## ATLAS Review

Tasks, plans and RFCs live in review projects, not workspaces. Base path: `/api/v1/review`.

| Method | Path | Use |
|---|---|---|
| GET | `/review/projects` | Review projects the caller reaches |
| POST | `/review/{project}/items` | Submit or revise by `task_id`. Same content again changes nothing |
| GET | `/review/{project}/items?status=&kind=&rfc_no=` | List, newest first |
| GET | `/review/{project}/items/{task_id}` | Status, `approved_is_current`, decision, comments, content |
| GET | `/review/{project}/rfcs/{number}` | Look up an RFC by number (`7` or `RFC-0007`) |

- Project members only. Use a project key or a member's user-level key; workspace keys get `403`.
- Keys never approve or reject. A reviewer decides in the web app, one revision at a time.

## Errors

```json
{ "error": { "code": "conflict", "message": "…", "details": [] } }
```

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid`, `invalid_path`, `invalid_frontmatter`, `group_not_found` | Bad path, frontmatter or body |
| 401 | `unauthorized` | Missing or bad token |
| 403 | `forbidden`, `group_forbidden` | Missing scope, group or role |
| 404 | `not_found` | Not found, or no access |
| 409 | `conflict` | Page changed since it was read |
| 413 | `too_large` | Upload over the size limit |
| 415 | `unsupported_type` | File type not allowed |
| 429 | `rate_limited` | Too many requests; wait `Retry-After` seconds |

## MCP connector

ATLAS also exposes a Model Context Protocol (MCP) server for harnesses that support MCP connectors. It uses the same user-level credentials as the API.

- Endpoint: `/mcp` (also `/api/mcp` and `/api/v1/mcp`)
- Transport: streamable HTTP (JSON-RPC over POST)
- Auth: `Authorization: Bearer at_…` or HTTP Basic auth with `client_id:client_secret` from an MCP OAuth client created on the Account page.
- Tools: `get_build_info`, `list_workspaces`, `get_workspace`, `get_tree`, `get_page`, `search_pages`, `submit_changeset`, `submit_review`, `get_review`, `get_rfc`, `list_reviews`

Create and rotate MCP OAuth clients on the Account page. The client secret is shown only once.

## Rate limits

Per token, or per IP for anonymous calls. Defaults: 600 reads and 120 writes per minute. Operators can change them; see [[operate/index]].

For the compact table agents use, see [[api/agent-reference]].
