import "server-only";

import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, members, workspaces, type Role } from "@/db/schema";
import { ApiError } from "@/lib/access";
import { authenticateApi } from "@/app/api/v1/_lib/http";
import { submitChangeset } from "@/lib/changesets";
import { getLivePage } from "@/lib/pages";
import { searchPages } from "@/lib/search";
import { requestMetaFrom } from "@/lib/request";
import { getSessionUser } from "@/lib/auth";
import { sha256 } from "@/lib/crypto";
import { canSeeGroup, canSeePath, hasGroupScope } from "@/app/api/v1/_lib/http";
import { getWorkspaceTree } from "@/lib/tree";
import { getBuildInfo } from "@/lib/changelog";
import { BUILD_ID } from "@/lib/build";
import { reviewAuth } from "@/app/api/v1/_lib/reviews";
import { listReviews, loadReview, REVIEW_STATUSES, reviewJson, reviewListJson, submitReview } from "@/lib/reviews";

type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

const TOOLS: ToolDef[] = [
  { name: "get_build_info", description: "Get server build id and changelog. Check this first; if build_id differs from cached, read /api/changelog.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "list_workspaces", description: "List workspaces reachable by the caller.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "get_workspace", description: "Get workspace info.", inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"], additionalProperties: false } },
  { name: "get_tree", description: "Get the workspace page tree.", inputSchema: { type: "object", properties: { slug: { type: "string" } }, required: ["slug"], additionalProperties: false } },
  { name: "get_page", description: "Read a page by path.", inputSchema: { type: "object", properties: { slug: { type: "string" }, path: { type: "string" } }, required: ["slug", "path"], additionalProperties: false } },
  { name: "search_pages", description: "Search pages in a workspace.", inputSchema: { type: "object", properties: { slug: { type: "string" }, q: { type: "string" }, limit: { type: "number" } }, required: ["slug", "q"], additionalProperties: false } },
  { name: "submit_changeset", description: "Submit an ATLAS changeset.", inputSchema: { type: "object", properties: { slug: { type: "string" }, message: { type: "string" }, ops: { type: "array" }, idempotency_key: { type: "string" } }, required: ["slug", "message", "ops"], additionalProperties: false } },
  { name: "submit_review", description: "Submit or revise a task, plan or RFC (Markdown) for human review. Same task_id replaces the whole document as a new revision. Agents can never approve.", inputSchema: { type: "object", properties: { project: { type: "string", description: "Review project slug (not a workspace)" }, task_id: { type: "string" }, content: { type: "string" }, kind: { type: "string", enum: ["task", "rfc"] }, rfc_no: { type: "number" } }, required: ["project", "task_id", "content"], additionalProperties: false } },
  { name: "get_review", description: "Read a task, plan or RFC by task_id: status, approved_is_current, decision, comments, content.", inputSchema: { type: "object", properties: { project: { type: "string", description: "Review project slug (not a workspace)" }, task_id: { type: "string" } }, required: ["project", "task_id"], additionalProperties: false } },
  { name: "get_rfc", description: "Read an RFC by number (7 or RFC-0007).", inputSchema: { type: "object", properties: { project: { type: "string", description: "Review project slug (not a workspace)" }, rfc_no: { type: ["number", "string"] } }, required: ["project", "rfc_no"], additionalProperties: false } },
  { name: "list_reviews", description: "List tasks, plans and RFCs, newest first. Optional status and kind filters.", inputSchema: { type: "object", properties: { project: { type: "string", description: "Review project slug (not a workspace)" }, status: { type: "string", enum: ["submitted", "changes_requested", "approved", "rejected"] }, kind: { type: "string", enum: ["task", "rfc"] } }, required: ["project"], additionalProperties: false } },
];

async function listWorkspaces(req: Request) {
  const { getWorkspaceOwnerUsername, workspacePath } = await import("@/lib/workspace-owner");
  const enrich = async (rows: { id: string; createdBy: string | null; name: string; slug: string; description: string; visibility: string; requireReview: boolean; role: Role | null }[]) =>
    Promise.all(rows.map(async (row) => {
      const owner = await getWorkspaceOwnerUsername({ id: row.id, createdBy: row.createdBy } as never);
      return { name: row.name, slug: row.slug, owner, description: row.description, visibility: row.visibility, require_review: row.requireReview, role: row.role, build_id: BUILD_ID, api_url: `/api/v1/w/${row.slug}`, web_url: workspacePath(owner, row.slug) };
    }));
  const authz = req.headers.get("authorization");
  if (authz?.startsWith("Bearer ")) {
    const raw = authz.slice(7).trim();
    const [token] = await db.select().from(apiTokens).where(eq(apiTokens.tokenHash, sha256(raw))).limit(1);
    if (!token || token.revokedAt) throw new ApiError(401, "unauthorized", "Invalid key");
    if (!token.scopes.includes("read")) throw new ApiError(403, "forbidden", "Key lacks 'read' scope");
    if (token.workspaceId) {
      const [row] = await db.select({ id: workspaces.id, createdBy: workspaces.createdBy, name: workspaces.name, slug: workspaces.slug, description: workspaces.description, visibility: workspaces.visibility, requireReview: workspaces.requireReview }).from(workspaces).where(and(eq(workspaces.id, token.workspaceId), isNull(workspaces.deletedAt))).limit(1);
      if (!row) throw new ApiError(404, "not_found", "Workspace not found");
      await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
      return enrich([{ ...row, role: null }]);
    }
    if (!token.userId) throw new ApiError(401, "unauthorized", "Invalid key");
    const rows = await db.select({ id: workspaces.id, createdBy: workspaces.createdBy, name: workspaces.name, slug: workspaces.slug, description: workspaces.description, visibility: workspaces.visibility, requireReview: workspaces.requireReview, role: members.role }).from(members).innerJoin(workspaces, eq(workspaces.id, members.workspaceId)).where(and(eq(members.userId, token.userId), isNull(workspaces.deletedAt))).orderBy(asc(workspaces.name));
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, token.id));
    return enrich(rows);
  }
  const user = await getSessionUser();
  if (!user) throw new ApiError(401, "unauthorized", "Authentication required");
  const rows = await db.select({ id: workspaces.id, createdBy: workspaces.createdBy, name: workspaces.name, slug: workspaces.slug, description: workspaces.description, visibility: workspaces.visibility, requireReview: workspaces.requireReview, role: members.role }).from(members).innerJoin(workspaces, eq(workspaces.id, members.workspaceId)).where(and(eq(members.userId, user.id), isNull(workspaces.deletedAt))).orderBy(asc(workspaces.name));
  return enrich(rows);
}

async function callTool(req: Request, name: string, args: Record<string, unknown>) {
  switch (name) {
    case "get_build_info": {
      return getBuildInfo();
    }
    case "list_workspaces": {
      return { workspaces: await listWorkspaces(req) };
    }
    case "get_workspace": {
      const slug = String(args.slug);
      const auth = await authenticateApi(req, slug, "read");
      const ws = auth.workspace;
      const rootVisible = canSeeGroup(auth, null);
      const { getLivePage } = await import("@/lib/pages");
      const { getWorkspaceOwnerUsername, workspacePath } = await import("@/lib/workspace-owner");
      const [schema, index] = rootVisible ? await Promise.all([getLivePage(ws.id, "schema"), getLivePage(ws.id, "index")]) : [null, null];
      const owner = await getWorkspaceOwnerUsername(ws);
      return {
        name: ws.name,
        slug: ws.slug,
        owner,
        description: ws.description,
        visibility: ws.visibility,
        require_review: ws.requireReview,
        schema_revision: schema?.revision.id ?? null,
        index_revision: index?.revision.id ?? null,
        build_id: BUILD_ID,
        web_url: workspacePath(owner, ws.slug),
      };
    }
    case "get_tree": {
      const slug = String(args.slug);
      const auth = await authenticateApi(req, slug, "read");
      const tree = await getWorkspaceTree(auth.workspace.id);
      // Filter groups/pages by token group scope.
      if (auth.kind === "token" && !!auth.token.groupScope) {
        const visibleGroupSlugs = new Set((auth.token.groupScope ?? []).filter(Boolean));
        const rootVisible = visibleGroupSlugs.has("");
        const groups = tree.groups.filter((g) => visibleGroupSlugs.has(g.slug)).map((g) => ({ slug: g.slug, name: g.name, description: g.description, index: g.index ? { path: g.index.path, title: g.index.title } : null, pages: g.pages.map((p) => ({ path: p.path, title: p.title })) }));
        return { root: rootVisible ? { index: tree.root.index ? { path: tree.root.index.path, title: tree.root.index.title } : null, pages: tree.root.pages.map((p) => ({ path: p.path, title: p.title })) } : { index: null, pages: [] }, groups };
      }
      return {
        root: { index: tree.root.index ? { path: tree.root.index.path, title: tree.root.index.title } : null, pages: tree.root.pages.map((p) => ({ path: p.path, title: p.title })) },
        groups: tree.groups.map((g) => ({ slug: g.slug, name: g.name, description: g.description, index: g.index ? { path: g.index.path, title: g.index.title } : null, pages: g.pages.map((p) => ({ path: p.path, title: p.title })) })),
      };
    }
    case "get_page": {
      const slug = String(args.slug);
      const path = String(args.path);
      const auth = await authenticateApi(req, slug, "read");
      if (!canSeePath(auth, path)) throw new ApiError(403, "forbidden", "Token lacks access to this page");
      const live = await getLivePage(auth.workspace.id, path);
      if (!live) throw new ApiError(404, "not_found", "Page not found");
      return { path: live.revision.path, title: live.revision.title, revision_id: live.revision.id, number: live.revision.number, content: live.revision.content, updated_at: live.page.updatedAt.toISOString() };
    }
    case "search_pages": {
      const slug = String(args.slug);
      const q = String(args.q);
      const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
      const auth = await authenticateApi(req, slug, "read");
      const scoped = hasGroupScope(auth);
      const hits = (await searchPages(auth.workspace.id, q, scoped ? Math.min(limit * 5, 250) : limit)).filter((h) => canSeePath(auth, h.path)).slice(0, limit);
      return { query: q, results: hits.map((h) => ({ path: h.path, title: h.title, snippet: h.snippet, rank: Number(h.rank) })) };
    }
    case "submit_changeset": {
      const slug = String(args.slug);
      const auth = await authenticateApi(req, slug, "write");
      // requireIdentified
      if (auth.kind === "anonymous") throw new ApiError(401, "unauthorized", "Authentication required");
      const result = await submitChangeset(auth.workspace, auth.actor, { message: String(args.message), ops: args.ops as never, idempotencyKey: args.idempotency_key ? String(args.idempotency_key) : undefined }, requestMetaFrom(req), auth);
      const { getWorkspaceOwnerUsername, workspacePath } = await import("@/lib/workspace-owner");
      const owner = await getWorkspaceOwnerUsername(auth.workspace);
      return { changeset_number: result.changeset.number, status: result.changeset.status, build_id: BUILD_ID, revisions: result.revisions, review_url: result.changeset.status === "pending" ? `${workspacePath(owner, auth.workspace.slug)}/review/${result.changeset.number}` : null };
    }
    case "submit_review": {
      const { auth, url } = await reviewAuth(req, String(args.project), "write");
      const r = await submitReview(auth.project, auth.actor, { task_id: args.task_id, content: args.content, kind: args.kind, rfc_no: args.rfc_no }, requestMetaFrom(req));
      const v = (await loadReview(auth.project.id, { id: r.doc.id }))!;
      return { ...reviewJson(v, url(r.doc.taskId), { content: false }), revision_created: r.revisionCreated };
    }
    case "get_review": {
      const { auth, url } = await reviewAuth(req, String(args.project), "read");
      const v = await loadReview(auth.project.id, { taskId: String(args.task_id) });
      if (!v) throw new ApiError(404, "not_found", "Document not found");
      return reviewJson(v, url(v.doc.taskId));
    }
    case "get_rfc": {
      const n = Number(String(args.rfc_no).replace(/^rfc-/i, ""));
      if (!Number.isInteger(n) || n < 1) throw new ApiError(400, "invalid", "rfc_no must be a positive integer");
      const { auth, url } = await reviewAuth(req, String(args.project), "read");
      const v = await loadReview(auth.project.id, { rfcNo: n });
      if (!v) throw new ApiError(404, "not_found", "RFC not found");
      return reviewJson(v, url(v.doc.taskId));
    }
    case "list_reviews": {
      const { auth, url } = await reviewAuth(req, String(args.project), "read");
      const status = args.status ? String(args.status) : undefined;
      const kind = args.kind ? String(args.kind) : undefined;
      if (status && !REVIEW_STATUSES.includes(status as never)) throw new ApiError(400, "invalid", `status must be one of ${REVIEW_STATUSES.join(", ")}`);
      if (kind && kind !== "task" && kind !== "rfc") throw new ApiError(400, "invalid", "kind must be task or rfc");
      const rows = await listReviews(auth.project.id, { status: status as never, kind: kind as never });
      return { reviews: rows.map((r) => reviewListJson(r, url(r.doc.taskId))) };
    }
    default:
      throw new ApiError(400, "invalid_tool", `Unknown tool: ${name}`);
  }
}

function jsonRpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export async function handleMcp(req: Request): Promise<Response> {
  if (req.method === "GET") {
    return Response.json({ name: "atlas-mcp", version: BUILD_ID, build_id: BUILD_ID }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }
  if (req.method === "DELETE") {
    return new Response(null, { status: 204 });
  }
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json(jsonRpcError(null, -32700, "Parse error"), { status: 400 });
  }

  const handleOne = async (reqObj: any) => {
    const id = reqObj?.id;
    const method = reqObj?.method;
    // notification (no id) -> no response
    const isNotification = id === undefined || id === null;

    if (method === "initialize") {
      const result = {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "atlas", version: BUILD_ID },
      };
      if (isNotification) return null;
      return { jsonrpc: "2.0", id, result };
    }
    if (method === "notifications/initialized") {
      return null;
    }
    if (method === "ping") {
      if (isNotification) return null;
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      if (isNotification) return null;
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }
    if (method === "tools/call") {
      const name = String(reqObj?.params?.name ?? "");
      const args = (reqObj?.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = await callTool(req, name, args);
        if (isNotification) return null;
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: false } };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (isNotification) return null;
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: msg }], isError: true } };
      }
    }
    if (method === "resources/list") {
      if (isNotification) return null;
      return { jsonrpc: "2.0", id, result: { resources: [] } };
    }
    if (method === "resources/read") {
      if (isNotification) return null;
      return { jsonrpc: "2.0", id, error: { code: -32601, message: "Not implemented" } };
    }
    if (isNotification) return null;
    return jsonRpcError(id, -32601, `Method not found: ${method}`);
  };

  if (Array.isArray(body)) {
    const responses = (await Promise.all(body.map(handleOne))).filter(Boolean);
    if (responses.length === 0) return new Response(null, { status: 204 });
    return Response.json(responses, { status: 200, headers: { "Cache-Control": "no-store" } });
  }

  const single = await handleOne(body);
  if (single === null) return new Response(null, { status: 204 });
  return Response.json(single, { status: 200, headers: { "Cache-Control": "no-store" } });
}
