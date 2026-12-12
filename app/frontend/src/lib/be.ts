import "server-only";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

/**
 * Server-side client for the Go backend (RFC-0001). Server components and server actions call
 * internal endpoints (`/api/internal/...`, reachable only inside the container, nginx hides them)
 * with the caller's session cookie, client IP and user agent forwarded for auth and audit.
 */
const BE_URL = (process.env.BE_URL ?? "http://127.0.0.1:8080").replace(/\/$/, "");

export class BeError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

// shortcut: any string that is exactly an ISO UTC timestamp becomes a Date; switch to per-field revival if content ever matches.
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const revive = (_k: string, v: unknown) => (typeof v === "string" && ISO.test(v) ? new Date(v) : v);

async function forwardHeaders(): Promise<Record<string, string>> {
  const [jar, h] = await Promise.all([cookies(), headers()]);
  const out: Record<string, string> = {};
  const cookie = jar.toString();
  if (cookie) out.cookie = cookie;
  const fwd = h.get("x-forwarded-for") ?? h.get("x-real-ip");
  if (fwd) out["x-forwarded-for"] = fwd;
  const ua = h.get("user-agent");
  if (ua) out["user-agent"] = ua;
  return out;
}

type Init = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown };

/** Call the backend. Throws BeError on a non-2xx response. */
export async function beFetch<T>(path: string, init: Init = {}): Promise<T> {
  const h = await forwardHeaders();
  if (init.body !== undefined) h["content-type"] = "application/json";
  const res = await fetch(`${BE_URL}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: h,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: "no-store",
  });
  const text = await res.text();
  const data = text ? JSON.parse(text, revive) : null;
  if (!res.ok) {
    const e = data?.error ?? {};
    throw new BeError(res.status, e.code ?? "error", e.message ?? `Backend ${res.status}`, e.details);
  }
  return data as T;
}

/**
 * beFetch for pages: maps the backend's access answers to navigation, like requireWorkspaceAccess did.
 * 404 -> notFound(); 401 with details.next -> login redirect; code "moved" with details.location -> redirect.
 */
export async function be<T>(path: string, init: Init = {}): Promise<T> {
  try {
    return await beFetch<T>(path, init);
  } catch (e) {
    if (e instanceof BeError) {
      const d = (e.details ?? {}) as { next?: string; location?: string };
      if (e.code === "moved" && d.location) redirect(d.location);
      if (e.status === 401) redirect(`/login${d.next ? `?next=${encodeURIComponent(d.next)}` : ""}`);
      if (e.status === 404) notFound();
    }
    throw e;
  }
}

/** For server actions that return `{ error }` to the form instead of throwing. */
export async function beAction<T>(path: string, body: unknown = {}): Promise<{ data?: T; error?: string }> {
  try {
    return { data: await beFetch<T>(path, { method: "POST", body }) };
  } catch (e) {
    if (e instanceof BeError && e.status < 500) return { error: e.message };
    throw e;
  }
}
