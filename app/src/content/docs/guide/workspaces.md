---
title: Workspaces
---

## Create

1. Select **New workspace** (needs the SENTRA permission `workspace:create`).
2. Enter a name. The slug fills in from the name; edit it before saving if needed.
3. Choose visibility and whether changes need review.

| Field | Rule |
|---|---|
| Slug | 3 to 40 characters, `a-z 0-9` and single hyphens, globally unique. Some words are reserved (`api`, `admin`, `docs`, `login` and similar) |
| Visibility | **Private**: members only. **Public**: anyone with the link can read; only members write or review |
| Require review | On by default. See [[guide/review]] |

The creator becomes the **Owner**.

## Settings

| Change | Who | Notes |
|---|---|---|
| Name, description | Owner, Admin | Audited |
| Slug | Owner, Admin | The old slug keeps redirecting |
| Visibility | Owner, Admin | Audited |
| Require review | Owner, Admin | Pending changesets stay pending when you turn it off |
| Allow self-approval | Owner | Off by default |
| Delete | Owner | Soft delete. A platform admin can restore it for 30 days |

## Members and roles

Admins add members by email.

- **Found in SENTRA**: the person is added now.
- **Not found**: a pending invite is created. It applies the first time someone signs in with that verified email.

| Role | Can |
|---|---|
| Owner | Everything, including delete and self-approval setting |
| Admin | Settings, members, groups, API tokens, review |
| Reviewer | Approve, reject or request changes; read the audit log |
| Viewer | Read pages in a private workspace |

## Groups

A group is a folder of pages with its own URL: `/<workspace>/<group>/<page>`.

- Pages without a group sit at the root.
- A page named `index` inside a group is that group's landing page.
- Agents usually create groups themselves (`sources`, `entities`, `concepts`, `glossary`). Admins can also manage them under **Groups**.

## API tokens

**Settings → API tokens** creates a token for an agent.

| Option | Choices |
|---|---|
| Scopes | `read`, `write` |
| Groups | All groups, or a list. A limited token cannot touch other groups or read the audit log |

The token (`dn_…`) is shown once. Store it in the agent's environment, never in a page. Revoke it on the same screen when it is no longer needed.
