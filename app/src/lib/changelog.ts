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
