# BACKLOG

Agreed work that is not implemented yet. One section per item. When an item ships,
mark it done here or remove it.

---

## UI-1 — Make workspaces the dashboard

**Status:** pending · design agreed 2026-12-05
**Area:** dashboard (`src/app/[username]/page.tsx`, `src/lib/dashboard.ts`,
`src/app/admin/_components/TopBar.tsx`, `src/styles/dashboard.css`)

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

- [ ] Header shows logo | `Workspace` with a pending badge only when count > 0,
      and an avatar menu with account and sign out.
- [ ] `New workspace` appears in the workspace-list header, not the global header.
- [ ] `/[username]` lists workspaces; no global pending table or global recent feed.
- [ ] Clicking a workspace opens a detail with settings links, that workspace's
      pending review, that workspace's recent changes and `View workspace`.
- [ ] Pending counts only include changesets the user may review.
- [ ] Mobile: header collapses to logo + avatar; workspace list is one column.
- [ ] Another user's `/[username]` stays 404 unless the viewer is a platform admin.

### Open questions

- Keep the global stats tiles? If yes, where?
- Does the detail live only under `/[username]`, or should `/w/<slug>` show it to
  members too?
- Is the workspace list or the last workspace the landing page after sign-in?
- Should `logo | Workspace` become a workspace switcher now, or stay a label?

### Related

- Already fixed: the primary button text was accent-blue on an accent-blue
  background because `.dash a` outranked `.dash-btn--primary`
  (`src/styles/dashboard.css`).
