# ATLAS API: agent reference

Base: `$ATLAS_URL/api/v1/w/{workspace}`. Auth: `Authorization: Bearer at_…`. JSON in and out.
Discover: `GET $ATLAS_URL/api/v1/workspaces` lists every workspace a user-level key can reach.
Create: `POST $ATLAS_URL/api/v1/workspaces` `{slug, name?, description?, visibility?}` (CLI `create-workspace`; write commands do it on their own when the workspace is missing). User-level key with `write` and `workspace:create` only; the key's owner becomes owner; default private. 201 = the workspace; 409 = slug taken (or exists and hidden from you); 403 = workspace key or no permission.
Contract: every workspace response includes `owner`, `web_url` (`/{owner}/{slug}`), and `build_id`.
Check `GET $ATLAS_URL/api/changelog` (or `build_id` in `info`) before writing: if `build_id` differs from your cached id, read the changelog and adapt.

## Endpoints

| Method | Path | Scope | `atlas` | Returns |
|---|---|---|---|---|
| GET | `` | read | `info` | `name, slug, owner, web_url, build_id, visibility, require_review, schema_revision, index_revision` |
| GET | `/tree` | read | `tree` | Groups and pages: `path, title, revision_id` |
| GET | `/pages/{path}` | read | `get <path>` | `path, title, revision_id, number, content, updated_at`. `?revision=<id>` for an old one |
| GET | `/pages/{path}/history` | read | `history <path>` | Revisions, newest first |
| GET | `/search?q=&limit=` | read | `search <q>` | `[{path, title, snippet, rank}]` |
| POST | `/attachments` | write | `upload <file>` | multipart field `file`. `{id, filename, mime, size, sha256, url, markdown}` |
| GET | `/attachments/{id}` | read | — | Metadata |
| GET | `/attachments/{id}/raw` | read | — | File bytes |
| POST | `/changesets` | write | `submit <json>` | `{changeset, revisions}`. Header `Idempotency-Key` |
| GET | `/changesets?status=` | read | `changesets` | List |
| GET | `/changesets/{number}` | read | `status <n>` | Status, decision note, per-file diff |

## Changeset body

```json
{
  "message": "ingest: Paddy Monitoring Proposal",
  "ops": [
    { "op": "group.create", "group": "sources", "name": "Sources" },
    { "op": "upsert", "path": "sources/paddy-proposal", "content": "---\ntitle: …\n---\n…", "base_revision": null },
    { "op": "upsert", "path": "index", "content": "…", "base_revision": "6f1c…" },
    { "op": "move", "path": "old-name", "new_path": "concepts/new-name", "base_revision": "a91e…" },
    { "op": "delete", "path": "drafts/x", "base_revision": "c002…" }
  ]
}
```

| Op | Fields |
|---|---|
| `upsert` | `path`, `content`, `base_revision` (`null` = create; must not exist) |
| `delete` | `path`, `base_revision` |
| `move` | `path`, `new_path`, `base_revision` |
| `group.create` | `group`, `name`, `description?` |
| `group.rename` | `group`, `name?`, `description?`, `new_group?` |
| `group.delete` | `group` (must be empty after earlier ops in the same changeset) |

- Atomic: all ops apply or none.
- Ops run in order. Create a group before pages that use it.
- Page path: `page` (root), `group/page` or `group/folder/.../page` (max 5 segments). Slug charset `a-z 0-9 -`. A path cannot be both a page and a folder (409).

## Status and errors

| Result | Meaning | Do |
|---|---|---|
| `changeset.status = "applied"` | Live now | Report page links (`web_url` + `/path`) |
| `changeset.status = "pending"` | Waiting for review | Report `{web_url}/review/{number}`; stop |
| `changes_requested` | Reviewer left a note | `atlas status <n>`; show note to user |
| `rejected` | Discarded | `atlas status <n>`; show reason |
| 400 `invalid` | Bad path, frontmatter or body | Fix and resubmit |
| 401 / 403 | Bad token / missing scope or group | Tell the user |
| 404 | Not found or no access | Check path and workspace |
| 409 `conflict` | `details: [{path, expected, current}]` | Re-read paths, re-apply, resubmit |

Errors: `{"error": {"code", "message", "details"}}`.

## ATLAS Review (tasks, plans, RFCs)

A human review gate for Markdown documents. Two bases, same endpoints below: `/api/v1/w/{workspace}/review` (the workspace's own review, created on first submit; config `ATLAS_WORKSPACE`, `-w`) and `/api/v1/review/{project}` (standalone review project; config `ATLAS_REVIEW_PROJECT`, `-p`). Members only (anonymous → 401, no access → 404); workspace members count for their workspace's review (owner/admin → owner). A workspace key reaches its own workspace's review only (403 on standalone projects, 404 on other workspaces); otherwise use a project key or a member's user-level key (write needs role owner or reviewer). Keys submit and read; only a signed-in reviewer decides in the web app.

| Method | Path | Scope | `atlas` | Returns |
|---|---|---|---|---|
| GET | `/api/v1/review/projects` | read | `review projects` | `{projects: [{slug, name, role, waiting, web_url}]}` |
| POST | `/items` | write | `review submit <task_id> <file.md> [--kind rfc] [--rfc N]` | Review (no `content`) + `revision_created`. 201 new, 200 updated or unchanged |
| GET | `/items?status=&kind=&rfc_no=` | read | `review list [--status S] [--kind K] [--rfc N]` | `{reviews: [Review]}`, newest first, max 200. `rfc_no` = the RFC and tasks referencing it |
| GET | `/items/{task_id}` | read | `review get <task_id>` | Review with `content`. `?history=1` adds `decisions` |
| GET | `/rfcs/{number}` | read | `review rfc <n>` | Same, by RFC number (`7`, `0007` or `RFC-0007`) |

Submit body: `{task_id, content, kind?, rfc_no?}`.

| Field | Rule |
|---|---|
| `task_id` | `[A-Za-z0-9._:-]`, max 128, unique per review project, not `settings`. Same id = whole document replaced as a new revision |
| `kind` | `task` (default) or `rfc` (a plan is an rfc). Cannot change later |
| `rfc_no` | Tasks only: reference to an RFC. RFC numbers are allocated by the server; sending one for an rfc is 400 |
| `content` | Markdown, max 1 MiB. Identical content = no new revision (`revision_created: false`), so retries are safe |

Review JSON:

| Field | Meaning |
|---|---|
| `id`, `url` | Document id; review page path for the human |
| `task_id`, `kind`, `rfc_no`, `rfc`, `title` | `rfc` is `RFC-0007` style; `title` is the first `# Heading` |
| `status` | `submitted`, `changes_requested`, `approved`, `rejected` |
| `current_revision`, `approved_revision` | Latest revision; last approved revision |
| `approved_is_current` | `true` only when the latest revision is the approved one |
| `decision` | Latest `{revision, status, reason, reviewer, at}` |
| `comments`, `open_comments` | `[{id, revision, body, author, resolved, at}]`; unresolved count |
| `content` | Current revision (reads only) |

- A new revision returns the document to `submitted`, even after approval.
- 409 `conflict` on submit = concurrent write; retry.

MCP tools for the same actions: `submit_review`, `get_review`, `get_rfc`, `list_reviews`.
