/**
 * SENTRA config and admin API (SENTRA_API_KEY = `snt_...` admin token).
 * No "server-only" import, so CLI scripts (seed, sentra:setup) can use it too. Never import from client components.
 */

export function sentraConfig() {
  const url = (process.env.SENTRA_URL ?? "").replace(/\/$/, "");
  const appUrl = (process.env.APP_URL ?? "http://localhost:3100").replace(/\/$/, "");
  return {
    url,
    apiKey: process.env.SENTRA_API_KEY ?? "",
    clientId: process.env.SENTRA_CLIENT_ID || "dnotes",
    /** Only for a SENTRA service that has a client secret. Public services (the sentra:setup default) use PKCE alone. */
    clientSecret: process.env.SENTRA_CLIENT_SECRET ?? "",
    appUrl,
    redirectUri: `${appUrl}/auth/callback`,
    postLogoutRedirectUri: `${appUrl}/`,
  };
}

export class SentraError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export function requireUrl() {
  const c = sentraConfig();
  if (!c.url) throw new SentraError(500, "not_configured", "SENTRA_URL is not set");
  return c;
}

export type SentraAdminUser = {
  id: string; // auth_id
  username: string;
  email: string | null;
  name: string;
  avatarUrl: string | null;
  isAdmin: boolean;
  isBanned: boolean;
};

export async function adminFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const c = requireUrl();
  if (!c.apiKey) throw new SentraError(500, "not_configured", "SENTRA_API_KEY is not set");
  const res = await fetch(`${c.url}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${c.apiKey}`, "content-type": "application/json", ...(init.headers ?? {}) },
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new SentraError(res.status, "admin_api_error", body.error ?? `SENTRA admin API ${res.status}`);
  return body as T;
}

export const sentraAdminConfigured = () => {
  const c = sentraConfig();
  return !!(c.url && c.apiKey);
};

/** Exact (case-insensitive) email match among SENTRA users, or null. */
export async function findSentraUserByEmail(email: string): Promise<SentraAdminUser | null> {
  const e = email.trim().toLowerCase();
  const { users } = await adminFetch<{ users: SentraAdminUser[] }>(`/api/admin/users?q=${encodeURIComponent(e)}`);
  return users.find((u) => (u.email ?? "").toLowerCase() === e) ?? null;
}
