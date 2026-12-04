---
title: Connect an agent
---

ATLAS ships a skill that teaches an LLM agent to keep a workspace up to date through the API. It includes `atlas`, a small command-line client (Python 3, standard library only).

## Set up

1. In the workspace: **Settings → API tokens**. Create a token with `read` and `write`.
2. Install the skill from the ATLAS repository:

    ```bash
    app/skills/atlas/install.sh --user              # every project
    app/skills/atlas/install.sh --project <dir>     # one project
    ```

3. Give the agent its configuration, as environment variables or a `.atlas.json` file:

    | Variable | Value |
    |---|---|
    | `ATLAS_URL` | Base URL of ATLAS, for example `https://atlas.example.com` |
    | `ATLAS_TOKEN` | A user-level key (`at_…`) reaches all your workspaces; a workspace key reaches only one |
    | `ATLAS_WORKSPACE` | The workspace slug |

4. Check the connection: `atlas info`.

On its first run the skill offers to install the default `schema` page. That page holds the workspace's writing conventions.

## What the agent does

| Task | You say | The agent |
|---|---|---|
| Ingest | "Ingest report.pdf into ATLAS" | Uploads the file, writes a source summary, updates related pages, `index` and `log`, all in one changeset |
| Query | "What does ATLAS say about X?" | Reads `index`, searches, answers with links. Can file the answer back as a page |
| Lint | "Lint ATLAS" | Finds orphans, broken links, contradictions and stale claims; proposes one fix changeset |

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

`atlas --help` lists every command.
