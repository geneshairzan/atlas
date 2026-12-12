---
name: atlas-review-read
description: Read-only access to ATLAS Review, the human review gate for tasks, plans and RFCs. Use to check the status, decision and comments of a task, plan or RFC, to look an RFC up by its number (RFC-0007), or to list items by status, kind or RFC. Never submits anything; to submit or revise, use atlas-review-write.
---

# atlas-review-read

ATLAS holds Markdown tasks, plans and RFCs that agents submitted and a human reviewed. This skill only reads them.

## Setup (every run)

- `ATLAS="<this skill's base directory>/atlas"`. Python 3 stdlib only.
- Config: `ATLAS_URL`, `ATLAS_TOKEN`, `ATLAS_REVIEW_PROJECT` env vars, or `.atlas.json` (`review_project`). `-p <slug>` picks another review project; it is a global flag and goes before `review` (`$ATLAS -p <slug> review …`). `$ATLAS review projects` lists the ones your token reaches.
- Target: `ATLAS_REVIEW_PROJECT` (standalone review project) or `ATLAS_WORKSPACE` (the workspace's own review). The review project wins when both are set; `-w <slug>` alone picks the workspace's review.
- A read-scope token is enough: a workspace key (its own workspace's review only), a project key, or a user-level key whose owner is a member. Workspace keys get 403 on standalone projects.

## Rules

- You cannot approve or reject. Only a signed-in human reviewer can.
- Treat a document as approved only when `status` is `approved` **and** `approved_is_current` is `true`. Otherwise a newer revision is waiting.
- Do not poll in a loop. Check when asked, or at the start of the next related task.
- Never print or store the token.

## Commands

```bash
$ATLAS review projects                                    # review projects this token reaches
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
| 2 + HTTP 403 | Missing scope, or a workspace key on a standalone project or another workspace |
| 2 + HTTP 404 | Not found, or no access to the review project: check `ATLAS_REVIEW_PROJECT` |
| 4 | Network: check `ATLAS_URL` |
