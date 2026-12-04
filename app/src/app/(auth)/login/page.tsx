import { redirect } from "next/navigation";
import { getSessionUser, safeNext } from "@/lib/auth";
import { sentraConfig } from "@/lib/sentra";

export const metadata = { title: "Sign in" };

const ERRORS: Record<string, string> = {
  state: "The sign-in request expired or was tampered with. Try again.",
  denied: "SENTRA did not allow this sign-in (account banned, service disabled, or access denied).",
  client: "SENTRA rejected dnotes as a client: check SENTRA_CLIENT_ID, and set SENTRA_CLIENT_SECRET if the service has a secret.",
  grant: "SENTRA rejected the sign-in code: check that APP_URL matches the callback URL registered in SENTRA, then try again.",
  sentra: "SENTRA could not complete the sign-in. Try again, or contact your administrator.",
  not_configured: "Sign-in is not configured: set SENTRA_URL on the server.",
  access_denied: "Sign-in was cancelled.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  if (await getSessionUser()) redirect(safeNext(next));
  const target = encodeURIComponent(safeNext(next));
  const configured = !!sentraConfig().url;
  return (
    <div className="dn-card dn-auth-card">
      <h1>Sign in to dnotes</h1>
      {error && <div className="dn-banner dn-banner--danger">{ERRORS[error] ?? ERRORS.sentra}</div>}
      {!configured && <div className="dn-banner dn-banner--warn">{ERRORS.not_configured}</div>}
      <p className="dn-hint">dnotes uses SENTRA single sign-on. Your SENTRA account decides who you are; workspace owners decide what you can see.</p>
      <div className="dn-auth-actions">
        <a className="dn-btn dn-btn--primary" href={`/auth/start?next=${target}`} aria-disabled={!configured}>Continue with SENTRA</a>
        <a className="dn-btn" href={`/auth/start?next=${target}&provider=google`} aria-disabled={!configured}>Continue with Google</a>
      </div>
      <p className="dn-hint">No account yet? Ask your SENTRA administrator.</p>
    </div>
  );
}
