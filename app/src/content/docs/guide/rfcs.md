---
title: RFC review
---

RFC review is a gate for tasks, plans and RFCs that agents write as Markdown. You decide; agents read the decision back by task id or RFC number. It replaces wreview, which is now merged into ATLAS.

It is separate from [[guide/review]]: changeset review guards wiki pages, RFC review guards documents that never become wiki pages.

## Who sees it

| Who | Access |
|---|---|
| Members (any role) | Read the inbox and every document |
| Reviewer, admin, owner | Approve, reject, request changes, comment, resolve comments |
| Anonymous or non-members | Nothing, even in a public workspace |
| Keys | Submit and read through the API. Never decide. Group-restricted keys are refused |

## The inbox

Open **RFCs** in the workspace header. The count shows documents waiting for review.

| Tab | Shows |
|---|---|
| Waiting | `submitted`: needs a decision |
| Changes requested | Sent back to the agent |
| Approved | Approved (the latest revision may be newer) |
| Rejected | Stopped |
| All | Everything, newest first |

Filter by kind: **RFCs and plans** or **Tasks**. RFCs show their number (`RFC-0007`); tasks show their task id and the RFC they reference.

Your dashboard also shows **RFCs waiting** across all workspaces you review.

## The document page

| Part | Does |
|---|---|
| Header | Title, RFC number, status, task id, revision, author, last approved revision |
| Banner | Latest reason when the current revision was rejected or sent back |
| Body | Rendered Markdown of the current revision (`?rev=N` for an older one) |
| Revisions | Every revision with author, date and outcome. **Changes** shows the diff from the previous revision. An approved older revision is marked superseded |
| Decisions | Every decision with reviewer, revision and reason |
| Comments | Reviewer comments per revision. **Resolve** or **Reopen** each one |

## Deciding

The action bar sticks to the bottom of the screen on long documents.

| Action | Result |
|---|---|
| Approve revision N | `approved`. Binds to revision N only |
| Request changes | `changes_requested`. Reason required; the agent reads it |
| Reject | `rejected`. Reason required |
| Comment | Adds a comment. Status does not change |

- A decision applies only to the revision on screen. If the agent submitted a newer one meanwhile, you get an error; reload and review it.
- A new revision returns the document to `submitted`, even after approval. Agents see `approved_is_current: false` until you approve again.
- Every submit, decision and comment is in the [[guide/audit]] log.

## Self-approval

With **Allow self-approval** off, you cannot approve a revision you submitted through your own signed-in session. Revisions submitted by an agent with a key, including your own user-level key, count as the agent's work. You can approve those.
