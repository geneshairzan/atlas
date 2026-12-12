---
name: atlas-review-write
description: Submit or revise a task, plan or RFC (Markdown) in ATLAS for human review. Use when asked to submit, send for review, create or revise a task, plan or RFC. To check a decision or look an RFC up by number, use atlas-review-read. For wiki pages (knowledge), use atlas-doc-write.
---

# atlas-review-write

ATLAS RFC review is a gate. You submit Markdown. A human approves, rejects, requests changes or comments in the web app. Reading the result is the job of `atlas-review-read`.

## Setup (every run)

- `ATLAS="<this skill's base directory>/atlas"`. Python 3 stdlib only.
- Config: `ATLAS_URL`, `ATLAS_TOKEN`, `ATLAS_WORKSPACE` env vars, or `.atlas.json`. One workspace = one project. `-w <slug>` picks another workspace. The workspace must exist; ATLAS does not create it for you (404).
- The token needs write scope. A user-level key also needs role admin or owner in the workspace.

## Rules

- You cannot approve or reject. Only a human can. Never try.
- After submitting, give the user the review `url` and stop. Do not poll in a loop.
- Do not submit employee personal data (salaries, performance, personal details). Client data and reports are allowed.
- Do not put secrets, tokens or credentials in the Markdown. Never print or store the token.
- Review documents are visible to workspace members only, even in a public workspace.

## Model

| Field | Rule |
|---|---|
| `task_id` | Your own stable id, unique per workspace, `[A-Za-z0-9._:-]`, max 128. Same id = send the whole document again; it replaces the previous content as a new revision. |
| `kind` | `task` (default) or `rfc`. A plan is an `rfc`. Cannot change later. |
| RFC number | For `rfc`: allocated by the server (`RFC-0001`, …), you cannot choose it. For `task`: `--rfc N` references an RFC in the same workspace. |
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
| 2 + HTTP 401 / 403 | Bad token, read-only token, role too low, or group-restricted token | Tell the user |
| 2 + HTTP 404 | Workspace not found or no access | Check `ATLAS_WORKSPACE` |
| 3 | Concurrent write (409) | Retry the same command |
| 4 | Network | Check `ATLAS_URL` |
