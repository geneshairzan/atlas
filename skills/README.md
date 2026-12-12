# ATLAS agent skills

Four skills give an agent access to ATLAS: the wiki (docs) and the review gate (tasks, plans, RFCs). They share one CLI, `_cli/atlas` (Python 3, standard library only).

| Skill | Use it to | Never |
|---|---|---|
| `atlas-doc-read` | Answer from the wiki with citations, show recent changes, check a changeset, run a lint report | Writes |
| `atlas-doc-write` | Ingest a file, write or update pages, file an answer back, apply lint fixes (one changeset per task) | Skips a pending review |
| `atlas-review-write` | Submit or revise a task, plan or RFC for a human decision | Approves or rejects |
| `atlas-review-read` | Read status, decision and comments, or look an RFC up by number | Submits |

## Install

Run from the repository root. The installer symlinks the skills, so a `git pull` updates them.

```bash
skills/install.sh --user                # every project (~/.claude/skills)
skills/install.sh --project <dir>       # one project (<dir>/.claude/skills)
skills/install.sh --user --uninstall    # remove
```

Moved from `app/frontend/skills/`? Run the installer again; old links no longer resolve.

## Configure

Set environment variables, or put `.atlas.json` in the working directory or a parent (`{"url", "token", "workspace", "review_project"}`).

| Variable | Value |
|---|---|
| `ATLAS_URL` | Base URL of ATLAS, for example `https://atlas.example.com` |
| `ATLAS_TOKEN` | An API key (`at_…`). Never commit it |
| `ATLAS_WORKSPACE` | Workspace slug: its docs, and its review when no review project is set. `-w <slug>` overrides it |
| `ATLAS_REVIEW_PROJECT` | Optional: a standalone review project, for work not tied to a workspace. `-p <slug>` overrides it |

`-w` and `-p` are global flags: they go before the command (`atlas -w docs review submit …`).

Check the setup: `skills/_cli/atlas info`.

## Keys

| Key | Reaches | Create it at |
|---|---|---|
| User-level | Every workspace and review project its owner belongs to. Can create a workspace if the owner has `workspace:create` | **Account → API keys** |
| Workspace | One workspace: its docs and its review. A group-scoped key reaches its groups only and no review | Workspace **Settings → API tokens** |
| Review project | One standalone review project | `/review/<project>/settings` → **Project keys** |

Writing needs the `write` scope. Submitting for review also needs role reviewer or owner.

## Missing workspace

When a write command (`submit`, `new-changeset --submit`, `upload`, `review submit`) targets a workspace that does not exist, the CLI creates it first:

- private, with the key's owner as owner;
- needs a user-level key with `write` and the `workspace:create` permission;
- stderr shows `{"note": "workspace_created", ...}`; the skill tells the user.

A 409 "slug is already taken" means the workspace exists but the key cannot see it. Ask for access; never pick another slug. To create one by hand: `atlas create-workspace <slug> [--name N] [--public]`.

## CLI

| Command | Does |
|---|---|
| `info`, `tree`, `get <path>`, `history <path>`, `search <q>` | Read the workspace |
| `new-changeset <dir> -m <msg> [--submit]` | Build a changeset from staged `<path>.md` files |
| `submit <file>`, `status <n>`, `changesets`, `log-tail` | Send and track changesets |
| `upload <file>` | Attach a file |
| `review submit <task_id> <file.md> [--kind rfc] [--rfc N]` | Submit or revise a task, plan or RFC |
| `review get <task_id>`, `review rfc <n>`, `review list`, `review projects` | Read review state |
| `create-workspace <slug>`, `build` | Create a workspace; show the server contract version |

Output is JSON on stdout. Exit codes: 1 usage or config, 2 HTTP error, 3 conflict (409), 4 network.

## Layout

| Path | Holds |
|---|---|
| `<skill>/SKILL.md` | The skill's instructions |
| `<skill>/atlas` | Link to `_cli/atlas` |
| `_cli/atlas` | The shared CLI |
| `_cli/reference/api.md` | Agent API reference (link) |
| `atlas-doc-write/reference/page-conventions.md` | Page conventions (link) |
| `install.sh` | Installer |

The two reference files are symlinks into `app/frontend/src/content/docs/`, so the docs site at `/docs` and the skills share one source. They resolve only in a full clone of the repository.

## Rules

- Agents never approve or reject; only a signed-in human decides.
- Do not submit employee personal data. Client data and reports are allowed.
- Never put tokens or credentials in submitted Markdown.

More: the ATLAS docs at `/docs/agents` and `/docs/api/agent-reference`, and `GET /api/changelog` on your ATLAS host for contract changes.
