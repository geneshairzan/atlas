# ATLAS API: agent reference

Base: `$ATLAS_URL/api/v1/w/{workspace}`. Auth: `Authorization: Bearer at_…`. JSON in and out.
Discover: `GET $ATLAS_URL/api/v1/workspaces` lists every workspace a user-level key can reach.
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
