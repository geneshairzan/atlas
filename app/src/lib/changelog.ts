import { BUILD_ID, BUILD_DATE } from "./build";

export type ChangelogEntry = {
  build_id: string;
  date: string;
  title: string;
  changes: string[];
  skill_action?: string;
  breaking?: boolean;
};

/** Newest first. Agents check BUILD_ID and read entries newer than their cached id. */
export const CHANGELOG: ChangelogEntry[] = [
  {
    build_id: BUILD_ID,
    date: BUILD_DATE,
    title: "RFC review (wreview merged in) + four skills",
    changes: [
      "New RFC review module: agents submit tasks, plans and RFCs as Markdown; a signed-in reviewer approves, rejects, requests changes or comments. wreview is merged into ATLAS.",
      "API: GET/POST /api/v1/w/{slug}/reviews (filters status, kind, rfc_no), GET /reviews/{task_id}, GET /rfcs/{number} (7, 0007 or RFC-0007).",
      "MCP tools: submit_review, get_review, get_rfc, list_reviews.",
      "A decision binds to one revision. A new revision returns the document to submitted; approved_is_current tells whether the approval still holds. Keys can never decide.",
      "Reviews are members-only, even in a public workspace. Group-restricted tokens get 403.",
      "Web: RFCs tab at /{owner}/{slug}/rfcs with inbox, revision diff, decisions, comments and a sticky action bar. Dashboard shows RFCs waiting. 'rfcs' is now a reserved path segment.",
      "Skill 'atlas' is replaced by atlas-doc-read, atlas-doc-write, atlas-review-read and atlas-review-write, sharing one CLI (app/skills/_cli/atlas). Install with app/skills/install.sh.",
      "CLI 0.2.0: 'atlas review submit|get|rfc|list', global -w/--workspace, new-changeset accepts nested folder paths (max 5 segments).",
    ],
    skill_action: "Reinstall skills with app/skills/install.sh. Use atlas-review-write to submit tasks, plans and RFCs; read decisions with atlas-review-read. Treat a document as approved only when approved_is_current is true.",
  },
  {
    build_id: "2026-12-12-01",
    date: "2026-12-12",
    title: "Nested folders inside groups",
    changes: [
      "Page paths can now nest folders inside a group: group/folder/.../page, up to 5 segments (group + 3 folders + page).",
      "A folder is a path prefix. Its landing page is {folder}/index; without one the reader shows an auto-generated list.",
      "A path cannot be both a page and a folder: creating group/a when group/a/... exists (or the reverse) returns 409. Move group/a to group/a/index to turn a page into a folder landing.",
      "Relative Markdown links resolve to the full nested path (the old two-level cut is removed).",
      "Reader sidebar shows folders as collapsible sections; the folder holding the current page opens automatically.",
      "Fixed: footer previous/next links and /index redirects doubled the workspace slug.",
    ],
    skill_action: "You may file pages under nested folders (group/folder/page). Use {folder}/index for folder landings. Do not create a page whose path is also a folder.",
  },
  {
    build_id: "2026-12-05-03",
    date: "2026-12-05",
    title: "GitHub-style workspace URLs",
    changes: [
      "Canonical workspace URLs are now /{owner}/{slug} (owner = creator username, fallback first member). /w/{slug} redirects to canonical (web UI no longer uses /w/).",
      "Workspace dashboard detail moved to /{owner}/{slug}/overview. Old /{viewer}/{slug} URLs redirect to canonical reader or overview.",
      "API workspace info, /api/v1/workspaces, and MCP tools now return owner, web_url, and build_id.",
      "Reader, search, history, review, audit, settings, members, tokens, and groups all live directly under /{owner}/{slug}/ (no _/ prefix).",
    ],
    skill_action: "Use web_url from info/list_workspaces for page links (web_url/path). Cache build_id and check /api/changelog on mismatch.",
    breaking: true,
  },
  {
    build_id: "2026-12-05-02",
    date: "2026-12-05",
    title: "MCP server + OAuth clients + username onboarding",
    changes: [
      "Added MCP endpoint at /mcp (also /api/mcp, /api/v1/mcp) with tools: get_build_info, list_workspaces, get_workspace, get_tree, get_page, search_pages, submit_changeset.",
      "Added MCP OAuth clients on Account page (client_id + rotatable client_secret, HTTP Basic auth).",
      "Username is now chosen by the user on first sign-in (default from email). Top-right menus show @username.",
      "API docs now document the MCP connector.",
    ],
    skill_action: "No skill change required. Use tools/list to discover tools.",
  },
  {
    build_id: "2026-12-05-01",
    date: "2026-12-05",
    title: "Changelog + build id",
    changes: [
      "Added /changelog (UI) and /api/changelog (JSON) with BUILD_ID signature.",
      "Health endpoint now returns build_id. Skill checks build_id on session start.",
    ],
    skill_action: "Check build_id via /api/changelog or /api/health; if newer than cached, read /api/changelog and adapt.",
  },
];

export const getBuildInfo = () => ({ build_id: BUILD_ID, date: BUILD_DATE, changelog_url: "/api/changelog", changelog_page: "/changelog" });
