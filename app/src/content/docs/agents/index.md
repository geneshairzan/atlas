---
title: Connect an agent
---

dnotes ships a skill that teaches an LLM agent to keep a workspace up to date through the API. It includes `dn`, a small command-line client (Python 3, standard library only).

## Set up

1. In the workspace: **Settings → API tokens**. Create a token with `read` and `write`.
2. Install the skill from the dnotes repository:

    ```bash
    app/skills/dnotes/install.sh --user              # every project
    app/skills/dnotes/install.sh --project <dir>     # one project
    ```

3. Give the agent its configuration, as environment variables or a `.dnotes.json` file:

    | Variable | Value |
    |---|---|
    | `DNOTES_URL` | Base URL of dnotes, for example `https://dnotes.example.com` |
    | `DNOTES_TOKEN` | The `dn_…` token |
    | `DNOTES_WORKSPACE` | The workspace slug |

4. Check the connection: `dn info`.

On its first run the skill offers to install the default `schema` page. That page holds the workspace's writing conventions.

## What the agent does

| Task | You say | The agent |
|---|---|---|
| Ingest | "Ingest report.pdf into dnotes" | Uploads the file, writes a source summary, updates related pages, `index` and `log`, all in one changeset |
| Query | "What does dnotes say about X?" | Reads `index`, searches, answers with links. Can file the answer back as a page |
| Lint | "Lint dnotes" | Finds orphans, broken links, contradictions and stale claims; proposes one fix changeset |

With review on, the agent reports the review link and stops. See [[agents/wiki-pattern]] for why the wiki is built this way.

## `dn` commands

| Command | Does |
|---|---|
| `dn info` | Workspace name, review setting, schema and index revisions |
| `dn tree` | Groups and pages |
| `dn get <path>` | Read a page (`--stage <dir>` records the revision for the next changeset) |
| `dn search <q>` | Full-text search |
| `dn upload <file>` | Upload an attachment; prints the Markdown link |
| `dn new-changeset -m "<message>"` | Build a changeset from staged files (`--submit` to send) |
| `dn status <n>` | Changeset status and reviewer note |
| `dn log-tail -n 5` | Recent `log` entries |

`dn --help` lists every command.
