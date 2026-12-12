import { headers } from "next/headers";

export type RequestMeta = { ip: string | null; userAgent: string | null };

export async function requestMeta(): Promise<RequestMeta> {
  const h = await headers();
  const fwd = h.get("x-forwarded-for");
  return { ip: fwd ? fwd.split(",")[0].trim() : h.get("x-real-ip"), userAgent: h.get("user-agent") };
}

export function requestMetaFrom(req: Request): RequestMeta {
  const fwd = req.headers.get("x-forwarded-for");
  return { ip: fwd ? fwd.split(",")[0].trim() : req.headers.get("x-real-ip"), userAgent: req.headers.get("user-agent") };
}
