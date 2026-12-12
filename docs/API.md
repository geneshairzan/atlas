# ATLAS API reference

| Field | Value |
|---|---|
| Version | v1 |
| Base URL | `https://<domain>/api/v1/w/{workspace}` (dev: `http://localhost:3100`) |
| Format | JSON in and out, except uploads (multipart) and raw files |
| Spec | `GET /api/v1/openapi.json` (OpenAPI 3.1, public) |
| Contract | `docs/ARCHITECTURE.md` Section 5 and Section 6 |

Examples below use:

```bash
export ATLAS=http://localhost:3100/api/v1/w/acme-wiki
export TOKEN=at_xxxxxxxxxxxxxxxxxxxxxxxx
```

## 0. Discover workspaces

`GET /api/v1/workspaces` returns every workspace the caller can reach. With a **user-level key**, that is every workspace its owner belongs to, so an agent can work across an account with one key.

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:3100/api/v1/workspaces
```

`POST /api/v1/workspaces` `{slug, name?, description?, visibility?}` creates one: user-level key with `write` whose owner has `workspace:create`. The owner becomes owner; default private. 201 returns the workspace; 409 means the slug is taken (or exists and is hidden from you); 403 for workspace keys or no permission. The CLI calls it when a write targets a missing workspace.

## 1. Authentication

| Method | Use | How |
|---|---|---|
| API key | Agents and scripts | `Authorization: Bearer at_…`. A workspace key is bound to one workspace (Settings → API keys); a user-level key reaches every workspace its owner belongs to (Account → API keys). Shown once |
| Session cookie | Browser (signed-in member) | Set by `/login`. Same routes work |
| Anonymous | Public workspaces only | Read routes only |

| Token property | Values |
|---|---|
| Scopes | `read`, `write` (write does not imply read; grant both for agents) |
| Group restriction | Optional list of groups on workspace keys; `""` = root. Writes outside the list return 403 |
| Revoke | Admin revokes in Settings; takes effect at once |

Private workspace without access returns **404**, never 401 or 403, so its existence is not revealed.

## 2. Errors

```json
{ "error": { "code": "conflict", "message": "Base revision is stale", "details": [ { "path": "index", "expected": "6f1c…", "current": "a2b9…" } ] } }
```

| HTTP | `code` | Meaning |
|---|---|---|
| 400 | `invalid` | Bad body, path, frontmatter or file type |
| 401 | `unauthorized` | Missing or invalid token |
| 403 | `forbidden` | Missing scope, group restriction, self-approval blocked |
| 404 | `not_found` | Not found or no access |
| 409 | `conflict` | Stale `base_revision`, or path exists on create |
| 413 | `too_large` | Upload above the size limit (default 25 MB) |
| 500 | `internal` | Server error |

## 3. Workspace

### GET `/`

Scope: read.

```bash
curl -s -H "Authorization: Bearer $TOKEN" $ATLAS
```

```json
{ "name": "Acme Wiki", "slug": "acme-wiki", "visibility": "private", "require_review": true,
  "schema_revision": "1b7e…", "index_revision": "6f1c…" }
```

### GET `/tree`

Scope: read. Groups and live pages.

```bash
curl -s -H "Authorization: Bearer $TOKEN" $ATLAS/tree
```

## 4. Pages

### GET `/pages/{path}`

Scope: read. `path` is `page`, `group/page` or `group/folder/.../page`. `?revision=<id>` returns an older revision.

```bash
curl -s -H "Authorization: Bearer $TOKEN" $ATLAS/pages/concepts/crop-zoning
```

```json
{ "path": "concepts/crop-zoning", "title": "Crop Zoning", "revision_id": "a2b9…", "number": 4,
  "content": "---\ntitle: Crop Zoning\n---\n…", "updated_at": "2026-12-04T09:12:00Z" }
```

### GET `/pages/{path}/history`

Scope: read. Revisions, newest first.

```bash
curl -s -H "Authorization: Bearer $TOKEN" $ATLAS/pages/index/history
```

### GET `/search?q=&limit=`

Scope: read. Full-text search over live pages. `snippet` contains `<mark>` highlights.

```bash
curl -s -G -H "Authorization: Bearer $TOKEN" --data-urlencode "q=crop yield" $ATLAS/search
```

## 5. Attachments

Files are stored **as is**. ATLAS does not read, extract or OCR content.

| Allowed | Types |
|---|---|
| Images | png, jpg, webp, gif |
| Documents | pdf, docx, doc, xlsx, xls, csv, pptx, md, txt |

### POST `/attachments`

Scope: write. Multipart field `file`. Same file (SHA-256) in the same workspace returns the existing attachment.

```bash
curl -s -H "Authorization: Bearer $TOKEN" -F "file=@proposal.pdf" $ATLAS/attachments
```

```json
{ "id": "3f2a…", "filename": "proposal.pdf", "mime": "application/pdf", "size": 482113,
  "sha256": "9c1d…", "url": "/api/v1/w/acme-wiki/attachments/3f2a…/raw",
  "markdown": "[proposal.pdf](att:3f2a…)" }
```

- Link from a page with `[label](att:<id>)`; embed images with `![alt](att:<id>)`.
- Under review, an attachment is visible to readers only once a live page links it. Unlinked uploads are purged after 7 days.

### GET `/attachments/{id}` and `/attachments/{id}/raw`

Scope: read. Metadata, or the file bytes (`Content-Disposition`, `X-Content-Type-Options: nosniff`).

```bash
curl -s -H "Authorization: Bearer $TOKEN" $ATLAS/attachments/3f2a…
curl -s -H "Authorization: Bearer $TOKEN" -o proposal.pdf $ATLAS/attachments/3f2a…/raw
```

## 6. Changesets (all writes)

A changeset is one atomic write: one or more operations and a message.

### POST `/changesets`

Scope: write. Header `Idempotency-Key` (recommended): a repeat with the same key returns the first result.

```bash
curl -s -X POST $ATLAS/changesets \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "Idempotency-Key: 7d0c2c1e-ingest-paddy" \
  -d @- <<'JSON'
{
  "message": "ingest: Paddy Monitoring Proposal",
  "ops": [
    { "op": "group.create", "group": "sources", "name": "Sources" },
    { "op": "upsert", "path": "sources/paddy-proposal", "content": "---\ntitle: Paddy Monitoring Proposal\ntype: source\n---\n[proposal.pdf](att:3f2a…)\n", "base_revision": null },
    { "op": "upsert", "path": "index", "content": "…", "base_revision": "6f1c…" }
  ]
}
JSON
```

| Op | Fields | Notes |
|---|---|---|
| `upsert` | `path`, `content`, `base_revision` | `null` = create; 409 if the page exists |
| `delete` | `path`, `base_revision` | History kept |
| `move` | `path`, `new_path`, `base_revision` | History kept |
| `group.create` | `group`, `name`, `description?` | |
| `group.rename` | `group`, `name?`, `description?`, `new_group?` | Page paths follow |
| `group.delete` | `group` | Must be empty after earlier ops |

Response:

```json
{ "changeset": { "id": "…", "number": 42, "status": "applied", "message": "ingest: …" },
  "revisions": [ { "path": "sources/paddy-proposal", "revision_id": "…", "number": 1 } ] }
```

| `status` | When |
|---|---|
| `applied` | Review off, or author is a human admin |
| `pending` | Review on and author is a token. `revisions` is empty |

### GET `/changesets?status=`

Scope: read. `status`: `pending`, `applied`, `rejected`, `changes_requested`.

```bash
curl -s -H "Authorization: Bearer $TOKEN" "$ATLAS/changesets?status=pending"
```

### GET `/changesets/{number}`

Scope: read. Status, decision note and per-file changes (`kind`, `path`, `oldContent`, `newContent`, `stale`).

```bash
curl -s -H "Authorization: Bearer $TOKEN" $ATLAS/changesets/42
```

## 7. Review flow

| Step | Who | Where |
|---|---|---|
| 1. Submit changeset | Agent (token) | `POST /changesets` → `pending` |
| 2. Open review | Reviewer (role reviewer, admin or owner) | `/{workspace}/_/review/{number}`: git-style diff, file list, unified or split view |
| 3. Decide | Reviewer | Approve (applies atomically), Reject (reason required), Request changes (note) |
| 4. Read decision | Agent | `GET /changesets/{number}` → `status`, `decision_note` |

- **Stale base**: if a page changed after the agent read it, the review page flags it; approve returns 409. The agent re-reads and submits a new changeset.
- **Self-approval**: the human who created the writing token cannot approve its changesets, unless the owner allows it in Settings.
- **Review off**: changesets apply at once. Turning review off leaves existing pending changesets to be decided.
- Decisions are made in the web UI (session), not with an agent token.

## 7a. ATLAS Review

Tasks, plans and RFCs for a human decision (merged from wreview). Paths below are relative to either base:

| Base | Project | Who |
|---|---|---|
| `/api/v1/w/{slug}/review` | The workspace's own review project, created on first use by a caller with workspace access | Workspace members (owner/admin → owner, reviewer → reviewer, viewer → viewer), the workspace's key (not group-scoped), review members |
| `/api/v1/review/{project}` | A standalone review project, or a workspace's review by its own slug | Project members: a project key, a member's user-level key or session |

Submit needs reviewer or owner. Anonymous gets 401, a workspace key on a standalone project 403, no access 404. Keys can submit and read; only a signed-in reviewer decides, in the web app.

`GET /api/v1/review/projects` lists the projects the caller reaches: `{projects: [{slug, name, role, waiting, web_url}]}`.

### POST `/items`

Body `{task_id, content, kind?, rfc_no?}`.

| Field | Rule |
|---|---|
| `task_id` | `[A-Za-z0-9._:-]`, max 128, not `settings`. Same id = whole document replaced as a new revision |
| `kind` | `task` (default) or `rfc`. Cannot change |
| `rfc_no` | Tasks only (reference). For `rfc` the server allocates it; sending one is 400 |
| `content` | Markdown, max 1 MiB. Identical content = no new revision |

Returns the Review (without `content`) plus `revision_created`. `201` new, `200` updated or unchanged, `409` concurrent write (retry).

### GET `/items?status=&kind=&rfc_no=`

List, newest first, max 200. `rfc_no` returns the RFC and the tasks that reference it.

### GET `/items/{task_id}` and `/rfcs/{number}`

One Review with `content`. `{number}` accepts `7`, `0007` or `RFC-0007`. `?history=1` adds every decision.

| Field | Meaning |
|---|---|
| `status` | `submitted`, `changes_requested`, `approved`, `rejected` |
| `current_revision`, `approved_revision` | Latest; last approved |
| `approved_is_current` | `true` only when the latest revision is the approved one |
| `decision` | Latest `{revision, status, reason, reviewer, at}` |
| `comments` | `[{id, revision, body, author, resolved, at}]` |
| `url` | Review page path |

## 8. Audit log

### GET `/audit`

Members with role reviewer or above (session), or a token with read scope. Append-only; every state change in the workspace is recorded.

| Query | Filter |
|---|---|
| `actor` | User email or `token:<name>` |
| `action` | e.g. `page.update`, `changeset.approve`, `workspace.visibility.change` |
| `path` | Page path |
| `from`, `to` | ISO dates |
| `format` | `json` (default) or `csv` (export) |

```bash
curl -s -G -H "Authorization: Bearer $TOKEN" --data-urlencode "action=changeset.approve" $ATLAS/audit
curl -s -H "Authorization: Bearer $TOKEN" -o audit.csv "$ATLAS/audit?format=csv&from=2026-12-01"
```

## 9. CLI

The agent skills share `skills/_cli/atlas` (repo root), a stdlib Python client for every route above. `atlas --help` lists commands; `atlas review --help` lists the RFC review commands; `-w <slug>` overrides the workspace.
