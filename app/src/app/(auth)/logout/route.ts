import { destroySession, getSessionUser } from "@/lib/auth";
import { recordAudit } from "@/lib/audit";
import { requestMetaFrom } from "@/lib/request";
import { logoutUrl, sentraConfig } from "@/lib/sentra";

/** Ends the dnotes session, then the SENTRA single sign-on session. POST only (no CSRF logout via links). */
export async function POST(req: Request) {
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(req.url).origin && origin !== sentraConfig().appUrl) {
    return new Response("Forbidden", { status: 403 });
  }
  const user = await getSessionUser();
  await destroySession();
  if (user) {
    await recordAudit({ workspaceId: null, actor: { type: "user", id: user.id, label: user.email }, action: "session.end", entityType: "user", entityId: user.id, meta: requestMetaFrom(req) });
  }
  let target = new URL("/", req.url).toString();
  try {
    target = logoutUrl();
  } catch {
    // SENTRA not configured: local sign-out only.
  }
  return Response.redirect(target, 303);
}
