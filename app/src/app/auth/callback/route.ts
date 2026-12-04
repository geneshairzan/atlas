import { cookies } from "next/headers";
import { timingSafeEqual } from "node:crypto";
import { createSession, safeNext, upsertUserFromSentra } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { requestMetaFrom } from "@/lib/request";
import { exchangeCode, revokeRefreshToken, SentraError, userInfo } from "@/lib/sentra";

const PKCE_COOKIE = "dn_pkce";

const fail = (req: Request, code: string) => Response.redirect(new URL(`/login?error=${code}`, req.url), 303);

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** SENTRA redirect target: check state, exchange code (PKCE), read userinfo, upsert user, start session. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const jar = await cookies();
  const raw = jar.get(PKCE_COOKIE)?.value;
  jar.delete({ name: PKCE_COOKIE, path: "/auth/callback" });

  const err = url.searchParams.get("error");
  if (err) return fail(req, err === "access_denied" ? "access_denied" : "denied");

  let saved: { state: string; verifier: string; next: string } | null = null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";
  if (!saved || !code || !same(state, saved.state)) return fail(req, "state");

  const meta = requestMetaFrom(req);
  try {
    const tokens = await exchangeCode(code, saved.verifier);
    const info = await userInfo(tokens.access_token);
    // dnotes keeps its own session; the SENTRA refresh token is not needed.
    if (tokens.refresh_token) await revokeRefreshToken(tokens.refresh_token);
    const user = await upsertUserFromSentra(info, meta);
    await createSession(user.id, meta);
    await recordAudit({ workspaceId: null, actor: { type: "user", id: user.id, label: user.email || user.sentraId }, action: "session.start", entityType: "user", entityId: user.id, after: { roles: info.roles }, meta });
    return Response.redirect(new URL(safeNext(saved.next), req.url), 303);
  } catch (e) {
    console.error("SENTRA sign-in failed:", e instanceof SentraError ? `${e.status} ${e.code} ${e.message}` : e);
    return fail(req, e instanceof SentraError && (e.status === 401 || e.status === 403) ? "denied" : "sentra");
  }
}
