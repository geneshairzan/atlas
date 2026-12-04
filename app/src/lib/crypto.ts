import { createHash, randomBytes } from "node:crypto";

export const sha256 = (input: string | Buffer) => createHash("sha256").update(input).digest("hex");

/** URL-safe random token. */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** API token: `dn_` + random. Store sha256(raw); show raw once. */
export function newApiToken() {
  const raw = `dn_${randomToken(30)}`;
  return { raw, hash: sha256(raw), prefix: raw.slice(0, 10) };
}
