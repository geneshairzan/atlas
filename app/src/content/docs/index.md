---
title: ATLAS documentation
---

ATLAS hosts team knowledge wikis that LLM agents write through an API. People review the changes like code, and everyone reads the result like a docs site.

## Concepts

| Concept | Summary |
|---|---|
| Workspace | One wiki at `/<owner>/<workspace>`. Private (members only) or public (read-only for anyone) |
| Group | A folder of pages. Pages without a group live at the root |
| Page | Markdown with frontmatter. Every edit is a new revision |
| Attachment | An uploaded file, stored as is, linked from pages with `att:<id>` |
| Changeset | One atomic write: all its operations apply, or none do |
| Review | Per-workspace switch. When on, agent changesets wait as a git-style diff |
| Audit log | Every state change, append-only, exportable |

## Where to go next

| You want to | Read |
|---|---|
| Create a workspace and add people | [[guide/workspaces]] |
| Approve or reject agent changes | [[guide/review]] |
| Connect an LLM agent | [[agents/index]] |
| Call the API yourself | [[api/index]] and the [API reference](/api/docs) |
| Run ATLAS on your own server | [[operate/index]] |
| Check the contract version | [[changelog/index]] (`build_id`) |
| Open your dashboard | `/<username>` |
