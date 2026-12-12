---
name: atlas-review-write
description: Submit or revise a task, plan or RFC (Markdown) in ATLAS for human review. Use when asked to submit, send for review, create or revise a task, plan or RFC. To check a decision or look an RFC up by number, use atlas-review-read. For wiki pages (knowledge), use atlas-doc-write.
---

# atlas-review-write

ATLAS Review is a gate. You submit Markdown. A human approves, rejects, requests changes or comments in the web app. Reading the result is the job of `atlas-review-read`.

## Setup (every run)

- `ATLAS="<this skill's base directory>/atlas"`. Python 3 stdlib only.
- Config: `ATLAS_URL`, `ATLAS_TOKEN`, and a target: `ATLAS_REVIEW_PROJECT` (standalone review project) or `ATLAS_WORKSPACE` (the workspace's own review), as env vars or `.atlas.json` (`review_project`, `workspace`). The review project wins when both are set; `-w <slug>` alone picks the workspace's review. `-p <slug>` picks another review project; it is a global flag and goes before `review` (`$ATLAS -p <slug> review …`). `$ATLAS review projects` lists the ones your token reaches.
- Every workspace has its own review (tasks, plans, RFCs, including reviews of doc updates); it is created on the first submit. If the workspace itself does not exist, `review submit` creates it first (private, the key's owner as owner; needs a user-level key with `workspace:create`). stderr then shows `{"note": "workspace_created", ...}`: tell the user. A 409 "slug is already taken" means it exists but the key cannot see it: ask the user for access. Standalone review projects, for work not tied to a workspace, are created by a person at `/review` in the web app (404 if it does not exist).
- The token needs write scope: a workspace key (its own workspace's review only, not group-scoped), a project key, or a user-level key whose owner is an owner or reviewer there (workspace owner/admin counts as owner). Workspace keys get 403 on standalone projects.

## Rules

- You cannot approve or reject. Only a human can. Never try.
- After submitting, give the user the review `url` and stop. Do not poll in a loop.
- Do not submit employee personal data (salaries, performance, personal details). Client data and reports are allowed.
- Do not put secrets, tokens or credentials in the Markdown. Never print or store the token.
- Review documents are visible to review project members, and for a workspace's review to that workspace's members.

## Model

| Field | Rule |
|---|---|
| `task_id` | Your own stable id, unique per review project, `[A-Za-z0-9._:-]`, max 128, not `settings`. Same id = send the whole document again; it replaces the previous content as a new revision. |
| `kind` | `task` (default) or `rfc`. A plan is an `rfc`. Cannot change later. |
| RFC number | For `rfc`: allocated by the server (`RFC-0001`, …), you cannot choose it. For `task`: `--rfc N` references an RFC in the same review project. |
| Content | Markdown, max 1 MiB. Raw HTML is not rendered. The first `# Heading` becomes the title. |

## Command

```bash
$ATLAS review submit <task_id> <file.md> [--kind task|rfc] [--rfc N]
```

- Always send the whole document. The new content replaces the old.
- Resubmitting identical content changes nothing (`revision_created: false`), so a retry is safe.
- A new revision puts the document back to `submitted`, even if an older revision was approved.
- Output has `status`, `rfc` and the review `url`. For a new RFC, report its number (`RFC-0007`) to the user.

## Revising after feedback

1. Read the decision with `atlas-review-read` (`$ATLAS review get <task_id>`).
2. Change the Markdown to address `decision.reason` and the unresolved `comments`.
3. `$ATLAS review submit` again with the same `task_id`. The document returns to `submitted` for another review.

## Errors

| Exit | Meaning | Do |
|---|---|---|
| 2 + HTTP 400 | Invalid input (bad `task_id`, `kind` change, chosen RFC number) | Fix and resubmit |
| 2 + HTTP 401 / 403 | Bad token, read-only token, role too low, or a workspace key | Tell the user |
| 2 + HTTP 404 | Review project not found or no access | Check `ATLAS_REVIEW_PROJECT` |
| 3 | Concurrent write (409) | Retry the same command |
| 4 | Network | Check `ATLAS_URL` |
