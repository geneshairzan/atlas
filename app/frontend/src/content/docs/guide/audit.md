---
title: Audit log
---

Every state change in a workspace is recorded. Entries are never edited or removed.

## What is logged

| Area | Examples |
|---|---|
| Content | `changeset.create`, `.apply`, `.approve`, `.reject`, `.request_changes` |
| Groups | `group.create`, `.rename`, `.delete` |
| Workspace | `workspace.create`, `.update`, `.slug.change`, `.visibility.change`, `.review.change`, `.delete`, `.restore`, `.ownership.transfer` |
| Access | `member.add`, `.join`, `.remove`, `.leave`, `.role.change`; `invite.create`, `.revoke`; `token.create`, `.revoke` |
| Files | `attachment.upload`, `.purge` |
| Sessions | `session.start`, `.end`, `.revoke` |

## Use it

Open **Audit** in the workspace header (Owner, Admin, Reviewer).

| Filter | Matches |
|---|---|
| Actor | A user or token |
| Action | Prefix, for example `changeset.` |
| Path | A page path |
| From, To | Date range (UTC) |

**Export** downloads the filtered log as CSV or JSON. The same data is at `GET /api/v1/w/<slug>/audit`; see the [API reference](/api/docs).
