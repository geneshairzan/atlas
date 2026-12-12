import { cookies } from "next/headers";
import { timingSafeEqual } from "node:crypto";
import { createSession, safeNext, upsertUserFromSentra } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { requestMetaFrom } from "@/lib/request";
import { exchangeCode, revokeRefreshToken, sentraConfig, SentraError, userInfo } from "@/lib/sentra";

const PKCE_COOKIE = "atlas_pkce";

/** Redirects use APP_URL: behind a proxy, req.url carries the container bind address (for example 0.0.0.0:3100). */
const to = (path: string) => Response.redirect(new URL(path, sentraConfig().appUrl), 303);
const fail = (code: string) => to(`/login?error=${code}`);

/** SENTRA (RFC 6749) error code -> login page message key. */
function failCode(code: string, status?: number): string {
  if (code === "invalid_client" || code === "unauthorized_client") return "client";
  if (code === "invalid_grant" || code === "invalid_request") return "grant";
  if (code === "access_denied") return status ? "denied" : "access_denied";
  return status === 401 || status === 403 ? "denied" : "sentra";
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** SENTRA redirect target: check state, exchange code (PKCE), read userinfo, upsert user, start session. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const jar = await cookies();
  const raw = jar.get(PKCE_COOKIE)?.value;
  jar.delete({ name: PKCE_COOKIE, path: "/auth/callback" });

  const err = url.searchParams.get("error");
  if (err) {
    console.error("SENTRA sign-in refused at authorize:", err, url.searchParams.get("error_description") ?? "");
    return fail(failCode(err));
  }

  let saved: { state: string; verifier: string; next: string } | null = null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";
  if (!saved || !code || !same(state, saved.state)) return fail("state");

  const meta = requestMetaFrom(req);
  try {
    const tokens = await exchangeCode(code, saved.verifier);
    const info = await userInfo(tokens.access_token);
    // ATLAS keeps its own session; the SENTRA refresh token is not needed.
    if (tokens.refresh_token) await revokeRefreshToken(tokens.refresh_token);
    const user = await upsertUserFromSentra(info, meta);
    await createSession(user.id, meta);
    await recordAudit({ workspaceId: null, actor: { type: "user", id: user.id, label: user.email || user.sentraId }, action: "session.start", entityType: "user", entityId: user.id, after: { roles: info.roles }, meta });
    if (!user.username) return to(`/username?next=${encodeURIComponent(safeNext(saved.next))}`);
    return to(safeNext(saved.next));
  } catch (e) {
    console.error("SENTRA sign-in failed:", e instanceof SentraError ? `${e.status} ${e.code} ${e.message}` : e);
    return fail(e instanceof SentraError ? failCode(e.code, e.status) : "sentra");
  }
}
