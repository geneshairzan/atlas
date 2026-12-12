import "server-only";
import { ApiError, apiErrorResponse, authenticateApi as authenticate, tokenAllowsGroup, type ApiAuth } from "@/lib/access";
import { enforceApiLimit, RateLimitError, rateLimitResponse } from "@/lib/ratelimit";
import { requestMetaFrom } from "@/lib/request";
import type { Changeset } from "@/db/schema";
import type { FileChange } from "@/lib/changesets";

export type SlugParams = { params: Promise<{ slug: string }> };

export const json = (data: unknown, status = 200, headers?: HeadersInit) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

/** Error -> JSON response. Rate limit errors carry Retry-After and X-RateLimit-* headers. */
export function errorResponse(e: unknown): Response {
  if (e instanceof RateLimitError) return rateLimitResponse(e);
  return apiErrorResponse(e);
}

/** Wrap a handler: ApiError / RateLimitError -> JSON error response. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      return errorResponse(e);
    }
  };
}

/** Rate-limit key: the token for token calls, otherwise the client IP. */
export function rateLimitKey(req: Request, auth: ApiAuth): string {
  if (auth.kind === "token") return `token:${auth.token.id}`;
  return `ip:${requestMetaFrom(req).ip ?? "unknown"}`;
}

/**
 * authenticateApi + rate limit. "write" scope uses the write budget
 * (RATE_LIMIT_WRITE_PER_MIN), everything else the read budget (RATE_LIMIT_READ_PER_MIN).
 */
export async function authenticateApi(req: Request, slug: string, scope: "read" | "write"): Promise<ApiAuth> {
  const auth = await authenticate(req, slug, scope);
  enforceApiLimit(scope, rateLimitKey(req, auth));
  return auth;
}

/** Group of a page path: first segment ("group/folder/page" -> "group"), "page" -> null (root). */
export const pathGroup = (path: string | null | undefined): string | null => {
  if (!path) return null;
  const i = path.indexOf("/");
  return i > 0 ? path.slice(0, i) : null;
};

/** Token group restriction applied to reads. Non-token callers see everything they can read. */
export const canSeePath = (auth: ApiAuth, path: string) => tokenAllowsGroup(auth, pathGroup(path));
export const canSeeGroup = (auth: ApiAuth, group: string | null) => tokenAllowsGroup(auth, group);
export const hasGroupScope = (auth: ApiAuth) => auth.kind === "token" && !!auth.token.groupScope;

/** Members or tokens only (no anonymous), e.g. for changesets and unlinked attachments. */
export function requireIdentified(auth: ApiAuth): asserts auth is Exclude<ApiAuth, { kind: "anonymous" }> {
  if (auth.kind === "anonymous") throw new ApiError(401, "unauthorized", "Authentication required");
}

/**
 * CSRF guard for cookie-authenticated writes: the Origin (or Referer) host must match the request host or APP_URL.
 * Token requests are not affected.
 */
export function assertSameOrigin(req: Request, auth: Pick<ApiAuth, "kind">) {
  if (auth.kind !== "user") return;
  const origin = req.headers.get("origin") ?? req.headers.get("referer");
  if (!origin) throw new ApiError(403, "csrf", "Missing Origin header");
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    throw new ApiError(403, "csrf", "Invalid Origin header");
  }
  const allowed = new Set([req.headers.get("x-forwarded-host"), req.headers.get("host")].filter(Boolean) as string[]);
  if (process.env.APP_URL) allowed.add(new URL(process.env.APP_URL).host);
  if (!allowed.has(host)) throw new ApiError(403, "csrf", "Cross-origin request rejected");
}


export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function changesetJson(cs: Changeset, author?: { type: string; label: string | null }) {
  return {
    id: cs.id,
    number: cs.number,
    status: cs.status,
    message: cs.message,
    author_type: cs.authorType,
    author: author?.label ?? null,
    created_at: iso(cs.createdAt),
    decided_at: iso(cs.decidedAt),
    decision_note: cs.decisionNote,
  };
}

export const fileChangeJson = (f: FileChange) => ({
  seq: f.seq,
  op: f.op,
  kind: f.kind,
  path: f.path,
  new_path: f.newPath,
  group: f.group,
  old_content: f.oldContent,
  new_content: f.newContent,
  base_revision: f.baseRevisionId,
  live_revision: f.liveRevisionId,
  stale: f.stale,
  summary: f.summary ?? null,
});
