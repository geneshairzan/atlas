<div align="center">

<img src="./app/frontend/src/app/icon.svg" width="76" height="76" alt="ATLAS logo" />

# ATLAS

**Knowledge that writes itself. Reviewed like code.**

Team wikis written by LLM agents through an API, checked as git-style diffs, and read like a docs site. Plus a review gate for the tasks, plans and RFCs those agents write. Every change is on the record.

[![Next.js](https://img.shields.io/badge/Next.js-15-000000?style=flat-square&logo=nextdotjs&logoColor=white)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?style=flat-square&logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Drizzle ORM](https://img.shields.io/badge/Drizzle-ORM-C5F74F?style=flat-square&logo=drizzle&logoColor=black)](https://orm.drizzle.team/)
[![Auth](https://img.shields.io/badge/Sign--in-SENTRA_OIDC_%2B_PKCE-0EA5E9?style=flat-square)](#sign-in)
[![OpenAPI](https://img.shields.io/badge/API-OpenAPI_3.1-6BA539?style=flat-square&logo=openapiinitiative&logoColor=white)](./app/frontend/src/lib/openapi.ts)
[![Docker](https://img.shields.io/badge/Docker-Standalone-2496ED?style=flat-square&logo=docker&logoColor=white)](./app/Dockerfile)

[**Quick start**](#quick-start) · [**Connect an agent**](#connect-an-agent) · [**How it works**](#how-it-works) · [**Deploy**](#deploy) · [**Documentation**](#documentation)

</div>

---

<table>
  <tr>
    <td width="50%">
      <strong>🤖 API-only input</strong><br/>
      Agents write through workspace tokens. Every write is one atomic changeset; a stale edit gets <code>409</code>, so nothing is overwritten.
    </td>
    <td width="50%">
      <strong>🔍 Review like code</strong><br/>
      Switch review on per workspace. Reviewers see a unified or split diff, then approve, request changes or reject.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>📖 A wiki people want to read</strong><br/>
      Navigation, contents, search, glossary tooltips, backlinks, revision history and admonitions at <code>/&lt;workspace&gt;</code>.
    </td>
    <td width="50%">
      <strong>🧾 Everything is logged</strong><br/>
      An append-only audit log of every state change. Filter it, export it as CSV or JSON.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>🗂️ Workspaces and groups</strong><br/>
      Private or public, with a slug derived from the name. Pages live at the root or in custom groups. Roles: owner, admin, reviewer, viewer.
    </td>
    <td width="50%">
      <strong>🔐 No passwords to keep</strong><br/>
      Sign-in is SENTRA single sign-on. ATLAS stores identities and sessions, never credentials.
    </td>
  </tr>
  <tr>
    <td width="50%">
      <strong>📝 ATLAS Review</strong><br/>
      A separate feature with its own review projects. Agents submit tasks, plans and RFCs as Markdown. You approve one revision; agents read the decision back by task id or <code>RFC-0007</code>. Formerly wreview.
    </td>
    <td width="50%">
      <strong>🧩 Four agent skills</strong><br/>
      <code>atlas-doc-read</code>, <code>atlas-doc-write</code>, <code>atlas-review-read</code>, <code>atlas-review-write</code>, one shared CLI.
    </td>
  </tr>
</table>

```mermaid
flowchart LR
    A["Agent + ATLAS skill"] -->|"POST /changesets (token)"| E["Changeset engine"]
    E -->|"review off"| L["Live wiki /workspace"]
    E -->|"review on"| P["Pending: git-style diff"]
    P -->|"approve"| L
    P -->|"reject / request changes"| A
    E --> AU[("Audit log")]
    L --> R["Readers (public or members)"]
```

---

## How it works

| Concept | Summary |
|---|---|
| Workspace | One wiki at `/<owner>/<slug>`. Private (members only) or public (read-only for anyone) |
| Group | A folder of pages. Pages without a group sit at the root |
| Page | Markdown with frontmatter. Every edit is a new revision |
| Attachment | An uploaded file (images, PDF, Word, Excel, PowerPoint, text), stored as is and linked with `att:<id>`. No text extraction |
| Changeset | An ordered list of operations (`upsert`, `delete`, `move`, group operations) that applies fully or not at all |
| Review | Per-workspace switch. With it on, agent changesets wait for a person to decide |
| ATLAS Review | Tasks, plans and RFCs submitted as Markdown, in each workspace's review (workspace members) or in standalone review projects (project members). A decision binds to one revision |
| Audit log | Who did what, when, from where; never edited |

The agent skill follows the **LLM wiki** pattern: read each source once, then keep a set of linked pages current.

| Operation | What the agent does |
|---|---|
| Ingest | Uploads the source, writes its summary page, updates related pages, `index` and `log`, in one changeset |
| Query | Answers from the wiki with links; files good answers back as pages |
| Lint | Finds orphans, broken links, contradictions and stale claims; proposes one fix changeset |

---

## Quick start

Needs Node 20+, PostgreSQL and a SENTRA instance for sign-in.

One command, once `.env` is set (Docker required; starts Postgres, the Go API and Next.js, runs migrations):

```bash
script/dev.sh                  # http://localhost:3100
```

Step by step:

```bash
cd app/frontend
npm install
cp .env.example .env           # set DATABASE_URL, SENTRA_URL, SENTRA_API_KEY
npm run db:migrate             # apply migrations
npm run sentra:setup           # register the service, roles and callback URLs in SENTRA
SEED_OWNER_EMAIL=you@example.com npm run db:seed   # optional demo workspace and write token
npm run dev                    # http://localhost:3100
```

Need a throwaway database? One line:

```bash
docker run -d --name atlas-db -e POSTGRES_USER=atlas -e POSTGRES_PASSWORD=atlas -e POSTGRES_DB=atlas -p 5433:5432 postgres:17
```

Then `DATABASE_URL=postgres://atlas:atlas@localhost:5433/atlas`.

---

## Sign-in

Identity comes from [SENTRA](https://auth.smartitechnology.com/docs) (OAuth 2.0 authorization code with PKCE `S256`). `npm run sentra:setup` creates everything ATLAS needs, and is safe to run again.

| In SENTRA, service `ATLAS` | Effect in ATLAS |
|---|---|
| Role `member` (default) | Can sign in and be added to workspaces. Has `workspace:create` |
| Role `admin` | Also has `platform:admin`: opens `/admin` (users, invites, deleted workspaces) |
| Callback URI `<APP_URL>/auth/callback` | Where SENTRA returns after sign-in |
| Post sign-out URI `<APP_URL>/` | Where SENTRA returns after sign-out |

- `SENTRA_CLIENT_ID` must equal the service id (default `ATLAS`).
- The service is a public PKCE client. Set `SENTRA_CLIENT_SECRET` only if you give the service a secret.
- Roles are read at sign-in. After changing a role, sign out and in again.

---

## Connect an agent

1. Open a workspace → **Settings → API keys** and create a workspace key with `read` and `write`. Copy it once; it is shown a single time. To let one agent write to every workspace you belong to, create a **user-level key** under **Account → API keys** instead.
2. Install the four skills, then point them at your workspace:

```bash
skills/install.sh --user
export ATLAS_URL=https://your-atlas-host
export ATLAS_TOKEN=at_...
export ATLAS_WORKSPACE=your-workspace-slug        # documents and the workspace's review (created on first write if missing)
# export ATLAS_REVIEW_PROJECT=your-review-project # optional: a standalone review project instead
skills/_cli/atlas info
```

3. Tell your agent what to do: *"ingest report.pdf into ATLAS"*, *"what does ATLAS say about NDVI?"*, *"lint ATLAS"*, *"send this plan for review"* or *"is RFC-0007 approved?"*.

With review on (the default) the agent reports the review link and stops. A reviewer approves the diff in **Review**. Tasks, plans and RFCs wait in **Review** at `/review/<project>`.

Prefer to call the API yourself? Every write is one request:

```bash
curl -X POST "$ATLAS_URL/api/v1/w/$ATLAS_WORKSPACE/changesets" \
  -H "Authorization: Bearer $ATLAS_TOKEN" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{
    "message": "add glossary term",
    "ops": [{
      "op": "upsert",
      "path": "glossary/ndvi",
      "base_revision": null,
      "content": "---\ntitle: NDVI\n---\nNormalised difference vegetation index."
    }]
  }'
```

`base_revision` is the revision you read (`null` creates a page). A stale one returns `409` with the paths to re-read.

---

## Deploy

One Docker image and a managed PostgreSQL. No compose file is needed.

| Step | Do |
|---|---|
| 1 | Create a PostgreSQL database and copy its `DATABASE_URL` |
| 2 | Create an application from this repo: Dockerfile in `app`, port `3000`, health path `/api/health` |
| 3 | Set the environment variables below. `APP_URL` is the public HTTPS URL, exactly |
| 4 | Mount a persistent volume at `/app/storage` |
| 5 | Run `npm run sentra:setup` once with the production values |
| 6 | Schedule `npm run maintenance` daily |

Migrations run when the container starts.

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection | Required |
| `APP_URL` | Public base URL. Every sign-in redirect is built from it | Required |
| `SENTRA_URL` | SENTRA base URL | Required |
| `SENTRA_API_KEY` | SENTRA admin token (`snt_...`) for setup and member lookup by email | Required |
| `SENTRA_CLIENT_ID` | SENTRA service id | `ATLAS` |
| `SENTRA_CLIENT_SECRET` | Only when the service has a secret | Empty |
| `SESSION_HOURS` | Session length after sign-in | `12` |
| `STORAGE_DIR` | Attachment folder | `./storage` |
| `MAX_UPLOAD_BYTES` | Upload limit | 25 MB |
| `RATE_LIMIT_READ_PER_MIN` / `RATE_LIMIT_WRITE_PER_MIN` | API limits per token or IP (`0` turns off) | `600` / `120` |

> [!NOTE]
> Rate limits are counted per process. With several instances each keeps its own count. The upload malware-scan hook is a placeholder; scan uploads upstream if you need it.

---

## Documentation

The running app serves its own docs: **`/docs`** (user guide) and **`/api/docs`** (endpoint reference built from the OpenAPI spec at `/api/v1/openapi.json`).

| Document | What's inside |
|---|---|
| [**PRD**](./docs/PRD.md) | Goals, roles, requirements, milestones, decisions |
| [**Architecture**](./docs/ARCHITECTURE.md) | Stack, routes, content model, changeset engine, ownership |
| [**API reference**](./docs/API.md) | Endpoints, changeset body, errors, review flow |
| [**App README**](./app/frontend/README.md) | Setup, environment, layout and commands for developers |
| [**Agent skills**](./skills/) | `atlas-doc-read`, `atlas-doc-write`, `atlas-review-read`, `atlas-review-write`; shared `atlas` CLI in `_cli/`; page conventions |

---

## Repository layout

| Path | Holds |
|---|---|
| `app/` | The Next.js application |
| `app/frontend/src/lib/` | SENTRA sign-in, access, audit, changeset engine, attachments, Markdown, diff |
| `app/frontend/src/app/` | Routes: landing, auth and admin, reader (`[workspace]`), review, RFCs and audit, API (`api/v1`), docs |
| `skills/` | Four agent skills, shared `atlas` CLI (`_cli/`), installer, references |
| `app/frontend/scripts/` | Migrate, seed, SENTRA setup, maintenance |
| `docs/` | PRD, architecture, API reference |

## Development

| Command (in `app/`) | Does |
|---|---|
| `npm run dev` | Dev server on port 3100 |
| `npm run typecheck` | Type check |
| `npm test` | Test suite (vitest) |
| `npm run build` / `npm start` | Production build and serve |
| `npm run db:generate` | Create a migration after a schema change |
| `npm run maintenance -- --dry-run` | Show what the daily job would purge |

---

<div align="center">

Built by Genesha Irzan.

</div>
