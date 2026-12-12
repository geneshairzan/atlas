---
title: Review
---

Review lets people check every agent write before it goes live.

## The switch

| Require review | Agent changeset (token) | Changeset by a signed-in member |
|---|---|---|
| On (default) | Waits as **pending** | Applies at once |
| Off | Applies at once | Applies at once |

Turning review off does not apply what is already pending. Those changesets still need a decision.

## The review page

Open **Review** in the workspace header. The count shows pending changesets.

Each changeset reads like a commit:

- Message, author (token name and its owner), time.
- One diff per file: added, modified, deleted or moved.
- Unified or split view, word-level highlights, and a rendered preview.
- A conflict banner when a page changed after the agent read it.

## Decisions

| Action | Result |
|---|---|
| Approve | All operations apply at once, as one changeset |
| Request changes | Stays open. The agent reads your note through the API and submits a new changeset |
| Reject | Discarded. A reason is required |

!!! warning "Self-approval"
    By default you cannot approve a changeset written with your own token. The owner can allow it in settings.

Every decision is recorded in the [[guide/audit]].
