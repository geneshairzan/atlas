---
title: Connect an agent
---

ATLAS ships four skills that teach an LLM agent to work with ATLAS through the API. They share `atlas`, a small command-line client (Python 3, standard library only).

| Skill | Scope | Never |
|---|---|---|
| `atlas-doc-read` | Answer from the wiki with citations, recent changes, changeset status, lint report | Writes |
| `atlas-doc-write` | Ingest sources, write pages, file answers back, apply lint fixes | Dodges a pending review |
| `atlas-review-read` | Status, decision and comments of a task, plan or RFC; look up an RFC by number | Submits |
| `atlas-review-write` | Submit or revise a task, plan or RFC for human review ([[guide/rfcs]]) | Approves or rejects |

## Set up

1. Create a key with `read` and `write`:
    - Documents: in the workspace, **Settings → API tokens**.
    - Review: a workspace key also reaches that workspace's review. For a standalone review project: **Settings → Project keys** (`/review/<project>/settings`).
    - Or one user-level key in your **account** that reaches both, by your membership.
2. Install the skills from the ATLAS repository:

    ```bash
    app/frontend/skills/install.sh --user              # every project
    app/frontend/skills/install.sh --project <dir>     # one project
    app/frontend/skills/install.sh --user --uninstall  # remove
    ```

    The installer links all four skills and removes the old single `atlas` skill.

    With a user-level key, a write to a workspace that does not exist yet creates it (private, you as owner). Your account needs `workspace:create`.

3. Give the agent its configuration, as environment variables or a `.atlas.json` file:

    | Variable | Value |
    |---|---|
    | `ATLAS_URL` | Base URL of ATLAS, for example `https://atlas.example.com` |
    | `ATLAS_TOKEN` | A user-level key (`at_…`) reaches your workspaces and review projects; a workspace or project key reaches only one |
    | `ATLAS_WORKSPACE` | The workspace slug: its documents, and its review when `ATLAS_REVIEW_PROJECT` is not set. `atlas -w <slug>` overrides it per command |
    | `ATLAS_REVIEW_PROJECT` | Review only: a standalone review project slug; wins over the workspace's review. `atlas -p <slug>` overrides it |

4. Check the connection: `atlas info`.

On its first run the skill offers to install the default `schema` page. That page holds the workspace's writing conventions.

## What the agent does

| Task | You say | The agent |
|---|---|---|
| Ingest | "Ingest report.pdf into ATLAS" | Uploads the file, writes a source summary, updates related pages, `index` and `log`, all in one changeset |
| Query | "What does ATLAS say about X?" | Reads `index`, searches, answers with links. Can file the answer back as a page |
| Lint | "Lint ATLAS" | Finds orphans, broken links, contradictions and stale claims; proposes one fix changeset |
| Submit for review | "Send this plan for review" | Submits the Markdown as an RFC, reports `RFC-000N` and the review link, stops |
| Check a decision | "Is RFC-0007 approved?" | Reads status; approved only when `approved_is_current` is true |

With review on, the agent reports the review link and stops. See [[agents/wiki-pattern]] for why the wiki is built this way.

## `atlas` commands

| Command | Does |
|---|---|
| `atlas info` | Workspace name, review setting, schema and index revisions |
| `atlas tree` | Groups and pages |
| `atlas get <path>` | Read a page (`--stage <dir>` records the revision for the next changeset) |
| `atlas search <q>` | Full-text search |
| `atlas upload <file>` | Upload an attachment; prints the Markdown link |
| `atlas new-changeset -m "<message>"` | Build a changeset from staged files (`--submit` to send) |
| `atlas status <n>` | Changeset status and reviewer note |
| `atlas log-tail -n 5` | Recent `log` entries |
| `atlas review submit <task_id> <file.md> [--kind rfc] [--rfc N]` | Submit or revise a task, plan or RFC |
| `atlas review get <task_id>` | Status, decision, comments and content |
| `atlas review rfc <n>` | Look up an RFC by number (`7` or `RFC-0007`) |
| `atlas review list [--status S] [--kind K] [--rfc N]` | List documents, newest first |

`atlas --help` lists every command.
