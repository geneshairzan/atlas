import "server-only";

/**
 * SENTRA identity provider client.
 *
 * - Sign-in: OAuth 2.0 authorization code + PKCE (S256), public client `SENTRA_CLIENT_ID` (default "dnotes").
 * - Profile: GET /oauth/userinfo with the access token (also enforces SENTRA bans).
 * - Admin API (`SENTRA_API_KEY`, an `snt_...` admin token): user lookup by email, service registration.
 *
 * dnotes permissions inside the SENTRA service:
 * - `platform:admin`   -> dnotes platform admin (/admin)
 * - `workspace:create` -> may create workspaces
 * A SENTRA global admin (role "admin") is treated as platform admin too.
 */

export const PERM_PLATFORM_ADMIN = "platform:admin";
export const PERM_WORKSPACE_CREATE = "workspace:create";

import { requireUrl, SentraError, sentraConfig } from "./sentra-admin";

export { SentraError, sentraConfig };

export function authorizeUrl(p: { state: string; codeChallenge: string; provider?: "google" }) {
  const c = requireUrl();
  const q = new URLSearchParams({
    response_type: "code",
    client_id: c.clientId,
    redirect_uri: c.redirectUri,
    scope: "openid profile email",
    state: p.state,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
  });
  if (p.provider) q.set("provider", p.provider);
  return `${c.url}/oauth/authorize?${q}`;
}

export function logoutUrl() {
  const c = requireUrl();
  const q = new URLSearchParams({ client_id: c.clientId, post_logout_redirect_uri: c.postLogoutRedirectUri });
  return `${c.url}/oauth/logout?${q}`;
}

export type TokenResponse = { access_token: string; refresh_token?: string; id_token?: string; expires_in: number };

export async function exchangeCode(code: string, codeVerifier: string): Promise<TokenResponse> {
  const c = requireUrl();
  const res = await fetch(`${c.url}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: c.redirectUri,
      client_id: c.clientId,
      code_verifier: codeVerifier,
      ...(c.clientSecret ? { client_secret: c.clientSecret } : {}),
    }),
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new SentraError(res.status, body.error ?? "token_error", body.error_description ?? "Token exchange failed");
  return body as TokenResponse;
}

export type SentraUserInfo = {
  sub: string;
  auth_id: string;
  service_id: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  roles: string[];
  permissions: string[];
};

export async function userInfo(accessToken: string): Promise<SentraUserInfo> {
  const c = requireUrl();
  const res = await fetch(`${c.url}/oauth/userinfo`, { headers: { authorization: `Bearer ${accessToken}` }, cache: "no-store" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new SentraError(res.status, body.error ?? "userinfo_error", body.error_description ?? "Could not read the SENTRA profile");
  return { roles: [], permissions: [], ...body } as SentraUserInfo;
}

export async function revokeRefreshToken(token: string) {
  const c = requireUrl();
  await fetch(`${c.url}/oauth/revoke`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token, client_id: c.clientId, ...(c.clientSecret ? { client_secret: c.clientSecret } : {}) }),
  }).catch(() => undefined);
}

/** Flags derived from SENTRA claims for this service. */
export function deriveFlags(info: Pick<SentraUserInfo, "roles" | "permissions">) {
  const isPlatformAdmin = info.permissions.includes(PERM_PLATFORM_ADMIN) || info.roles.includes("admin");
  return { isPlatformAdmin, canCreateWorkspace: isPlatformAdmin || info.permissions.includes(PERM_WORKSPACE_CREATE) };
}

export { adminFetch, findSentraUserByEmail, sentraAdminConfigured, type SentraAdminUser } from "./sentra-admin";
