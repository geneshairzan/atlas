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

## Rate limits

Per token, or per IP for anonymous calls. Defaults: 600 reads and 120 writes per minute. Operators can change them; see [[operate/index]].

For the compact table agents use, see [[api/agent-reference]].
