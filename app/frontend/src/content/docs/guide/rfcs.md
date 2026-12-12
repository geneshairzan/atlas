---
title: ATLAS Review
---

ATLAS Review is a gate for tasks, plans and RFCs that agents write as Markdown. You decide; agents read the decision back by task id or RFC number. It replaces wreview, which is now merged into ATLAS.

It is a separate feature from document workspaces and from [[guide/review]] (changeset review of wiki pages). Review has its own **review projects**, members, roles and keys. You do not need a workspace to use it, and deleting a workspace never touches review data.

## Review projects

Open **Review** in the top bar (or go to `/review`). It lists your review projects and how many documents wait in each.

- **New review project**: any signed-in user can create one with a name and slug. You become its owner.
- **Settings** (owners): rename, self-approval, members and project keys.
- Members are added by email. The person must have signed in to ATLAS once.
- A project needs at least one owner.

## Who sees it

| Who | Access |
|---|---|
| Viewer | Read the inbox and every document |
| Reviewer | Also approve, reject, request changes, comment, resolve comments |
| Owner | Also settings, members and project keys |
| Non-members | Nothing. Review projects are always private |
| Project keys | Submit and read in their project. Never decide |
| User-level keys | Submit and read in projects where their owner is a member. Submit needs reviewer or owner |
| Workspace keys | Refused. They belong to the document feature |

## The inbox

Open a project from `/review`. The address is `/review/<project>`.

| Tab | Shows |
|---|---|
| Waiting | `submitted`: needs a decision |
| Changes requested | Sent back to the agent |
| Approved | Approved (the latest revision may be newer) |
| Rejected | Stopped |
| All | Everything, newest first |

Filter by kind: **RFCs and plans** or **Tasks**. RFCs show their number (`RFC-0007`); tasks show their task id and the RFC they reference.

The **Review** badge in the top bar and **RFCs waiting** on your dashboard count documents waiting across every project where you are reviewer or owner.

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
- Every submit, decision and comment is recorded in the audit table with the project slug. It is not shown in a workspace audit log.

## Self-approval

With **Allow self-approval** off, you cannot approve a revision you submitted through your own signed-in session. Revisions submitted by an agent with a key, including your own user-level key, count as the agent's work. You can approve those.
