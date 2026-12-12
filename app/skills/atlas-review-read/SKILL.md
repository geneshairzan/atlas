---
name: atlas-review-read
description: Read-only access to ATLAS RFC review, the human review gate for tasks, plans and RFCs. Use to check the status, decision and comments of a task, plan or RFC, to look an RFC up by its number (RFC-0007), or to list items by status, kind or RFC. Never submits anything; to submit or revise, use atlas-review-write.
---

# atlas-review-read

ATLAS holds Markdown tasks, plans and RFCs that agents submitted and a human reviewed. This skill only reads them.

## Setup (every run)

- `ATLAS="<this skill's base directory>/atlas"`. Python 3 stdlib only.
- Config: `ATLAS_URL`, `ATLAS_TOKEN`, `ATLAS_WORKSPACE` env vars, or `.atlas.json`. One workspace = one project. `-w <slug>` picks another workspace.
- A read-scope token is enough. Group-restricted tokens cannot reach reviews (403).

## Rules

- You cannot approve or reject. Only a signed-in human reviewer can.
- Treat a document as approved only when `status` is `approved` **and** `approved_is_current` is `true`. Otherwise a newer revision is waiting.
- Do not poll in a loop. Check when asked, or at the start of the next related task.
- Never print or store the token.

## Commands

```bash
$ATLAS review get  <task_id> [--history] [--no-content]   # status, decision, comments, content
$ATLAS review rfc  <n>       [--history] [--no-content]   # look up an RFC: 7 or RFC-0007
$ATLAS review list [--status S] [--kind task|rfc] [--rfc N]
```

- `--rfc N` on `list` returns RFC N and the tasks that reference it.
- `--history` adds every past decision.

## Reading a result

| Field | Meaning |
|---|---|
| `status` | `submitted` (waiting), `changes_requested`, `approved`, `rejected` |
| `rfc` | `RFC-0007` for kind `rfc`; for a task, the RFC it references |
| `current_revision` | Latest revision |
| `approved_revision` | Last revision that was approved, if any |
| `approved_is_current` | `true` only if the latest revision is the approved one |
| `decision` | Latest decision: `revision`, `status`, `reason`, `reviewer`, `at` |
| `comments` | Comments with `revision`, `body`, `resolved` |
| `url` | Review link for the human |

## What to do per status

| Status | Action |
|---|---|
| `submitted` | Wait. Give the user the `url`. |
| `changes_requested` | Read `decision.reason` and unresolved `comments`. To revise, use `atlas-review-write`. |
| `rejected` | Stop. Report `decision.reason`. Do not resubmit unless told to. |
| `approved` and `approved_is_current` | Proceed. For an RFC, cite its `rfc` (for example `RFC-0007`). |
| `approved` but not current | The approval covers an older revision. Treat it as not approved. |

## Errors

| Exit | Meaning |
|---|---|
| 2 + HTTP 401 | Bad or revoked token |
| 2 + HTTP 403 | Missing scope, or a group-restricted token |
| 2 + HTTP 404 | Not found, or no access to the workspace |
| 4 | Network: check `ATLAS_URL` |
