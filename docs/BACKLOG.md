# BACKLOG

Agreed work for ATLAS. New items start as `pending`; shipped items stay for the record.

---

## UI-1 — Make workspaces the dashboard

**Status:** done · implemented 2026-12-05
**Area:** dashboard (`src/app/[username]/page.tsx`, `src/app/[username]/[workspace]/page.tsx`,
`src/app/[username]/_components/DashboardUI.tsx`, `src/lib/dashboard.ts`,
`src/lib/format.ts`, `src/app/admin/_components/TopBar.tsx`, `AvatarMenu.tsx`,
`src/styles/dashboard.css`, `src/styles/admin.css`)

### Problem

`/[username]` is one long mixed page: profile header, global stats, a global
pending-review table, workspace cards and a global recent-changes feed. It reads
like a report, not like a workspace home. Pending review is duplicated (its own
table and again in recent changes), and workspace actions are spread between the
cards, the global top bar and `/w/<slug>`.

### Target layout

**Header (global, every platform page)**

- left: `ATLAS` logo | `Workspace` — `Workspace` replaces `Dashboard` as the
  section label; show a count badge when the signed-in user has pending reviews
  they can decide.
- right: avatar circle with the user's initial. Click opens a small menu:
  `Account & keys`, `Sign out`.
- `New workspace` moves out of the header.

**Dashboard (`/[username]`)**

- the body is the workspace list; `+ Workspace` sits at the top right of the list.
- stats become per-workspace, or stay as a compact global strip above the list
  (decide — see open questions).
- clicking a workspace opens its detail; `View workspace` is an explicit link to
  the reader at `/w/<slug>`.

**Workspace detail**

- workspace name, role, visibility.
- settings entry points: general, members, tokens (existing
  `_/settings`, `_/members`, `_/tokens` pages).
- pending review for this workspace only (count + direct review links).
- recent changes for this workspace only.
- `View workspace →` to `/w/<slug>`.

### Routing options

1. `/[username]/[workspace]` — server-rendered detail, shareable URL, no client
   state. One extra dynamic segment; `/w/<slug>` still owns the reader.
2. A query param on `/[username]` (`?ws=slug`) — fewer routes, but the detail is
   not a real/shareable URL.
3. Client-side panel — no navigation, worst for sharing and the back button.

Recommendation: option 1.

### Acceptance

- [x] Header shows logo | `Workspace` with a pending badge only when count > 0,
      and an avatar menu with account and sign out.
- [x] `New workspace` appears in the workspace-list header, not the global header.
- [x] `/[username]` lists workspaces; no global pending table or global recent feed.
- [x] Clicking a workspace opens a detail with settings links, that workspace's
      pending review, that workspace's recent changes and `View workspace`.
- [x] Pending counts only include changesets the user may review.
- [x] Mobile: header collapses to logo + avatar; workspace list is one column.
- [x] Another user's `/[username]` stays 404 unless the viewer is a platform admin.

### Shipped as

- `GET /[username]` — workspace list with a compact global stats strip.
- `GET /[username]/[workspace]` — detail with counts, pending review, recent
  changes and manage links. Old workspace slugs redirect here.
- Top bar — `ATLAS / Workspace` with pending badge; avatar menu (client component)
  closes on outside click and Escape.
- Decisions: the global stats strip stayed; the list is the landing page; the
  header label is a link, not a switcher yet.

### Open questions

- Keep the global stats tiles? If yes, where? — kept above the list.
- Does the detail live only under `/[username]`? — yes; `/w/<slug>` stays the reader.
- Is the workspace list or the last workspace the landing page after sign-in? — list.
- Should `logo | Workspace` become a workspace switcher now, or stay a label? — later.

### Related

- Already fixed: the primary button text was accent-blue on an accent-blue
  background because `.dash a` outranked `.dash-btn--primary`
  (`src/styles/dashboard.css`).

---

## RFC-1 — RFC review merged from wreview

**Status:** done · implemented 2026-12-12
**Area:** `src/lib/reviews.ts`, `src/app/[username]/[workspace]/rfcs/**`, `src/app/api/v1/w/[slug]/{reviews,rfcs}/**`, `skills/**`

- wreview's review gate for tasks, plans and RFCs now lives in ATLAS. One wreview project = one ATLAS review project (separate from workspaces since RFC-5).
- Skills split into `atlas-doc-read`, `atlas-doc-write`, `atlas-review-read`, `atlas-review-write`.

### Follow-ups

| ID | Item | Status |
|---|---|---|
| RFC-2 | PWA for phone review (wreview was installable; ATLAS is not yet) | pending |
| RFC-3 | Publish an approved RFC into the wiki as a page | pending |
| RFC-4 | wreview data import and cutover (freeze, import with `--owner`, verify `rfc_no`, switch skills, retire wreview). Owner: Genesha Irzan | pending |
| RFC-5 | Decouple review from workspaces: review projects, members, project keys, `/review` UI, `/api/v1/review` API, CLI 0.3.0 | done 2026-12-12 |
| RFC-6 | Email invites for review project members (today: only people who signed in to ATLAS once) | pending |
| RFC-7 | Audit view for review projects (rows are recorded with the project slug but no page shows them) | pending |
