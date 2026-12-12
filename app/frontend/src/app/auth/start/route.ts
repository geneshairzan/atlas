import { cookies } from "next/headers";
import { createHash } from "node:crypto";
import { safeNext } from "@/lib/auth";
import { randomToken } from "@/lib/crypto";
import { authorizeUrl, sentraConfig } from "@/lib/sentra";

const PKCE_COOKIE = "atlas_pkce";

/** Starts SENTRA sign-in: PKCE verifier + state in a short-lived httpOnly cookie, then redirect to /oauth/authorize. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  if (!sentraConfig().url) return Response.redirect(new URL("/login?error=not_configured", sentraConfig().appUrl), 303);
  const next = safeNext(url.searchParams.get("next"));
  const provider = url.searchParams.get("provider") === "google" ? "google" : undefined;
  const state = randomToken(24);
  const verifier = randomToken(48);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  (await cookies()).set(PKCE_COOKIE, JSON.stringify({ state, verifier, next }), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/auth/callback",
    maxAge: 600,
  });
  return Response.redirect(authorizeUrl({ state, codeChallenge: challenge, provider }), 303);
}
