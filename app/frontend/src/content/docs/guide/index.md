---
title: User guide
---

How people use ATLAS: sign in, set up workspaces, read, review changesets and RFCs, and audit.

## Sign-in

ATLAS uses SENTRA single sign-on. It stores no passwords.

| SENTRA grant (service `atlas`) | Effect in ATLAS |
|---|---|
| Any account that signs in | Can be added to workspaces |
| Permission `workspace:create` | Can create workspaces (role `member` has it by default) |
| Permission `platform:admin` | Opens `/admin`: users, pending invites, deleted workspaces |

- An ATLAS session lasts 12 hours by default.
- Your dashboard is at `/<username>`: every workspace you belong to, pending reviews, RFCs waiting across your review projects, totals and recent activity.
- **Account** lists your active sessions; you can end any of them.
- **Sign out** also ends your SENTRA session.

## Pages in this guide

| Page | Covers |
|---|---|
| [[guide/workspaces]] | Create, visibility, slug, members, roles, groups, delete |
| [[guide/reading]] | Navigation, search, glossary tooltips, history |
| [[guide/review]] | Review switch, diff view, decisions, self-approval |
| [[guide/rfcs]] | ATLAS Review: review projects, tasks, plans and RFCs from agents, decisions per revision |
| [[guide/audit]] | What is logged, filters, export |
