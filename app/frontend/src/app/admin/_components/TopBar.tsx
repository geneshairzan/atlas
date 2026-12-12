import Link from "next/link";
import { getSessionUser } from "@/lib/auth";
import { countPendingReviews } from "@/lib/dashboard";
import { countWaitingReviews } from "@/lib/review-projects";
import { AtlasBrand } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/reader/ThemeToggle";
import { AvatarMenu } from "./AvatarMenu";
import "@/styles/admin.css";

/** Header for platform pages (dashboard, new workspace, account, admin). Workspace pages use the reader shell. */
export async function TopBar() {
  const user = await getSessionUser();
  const [pending, waiting] = user ? await Promise.all([countPendingReviews(user.id), countWaitingReviews(user.id)]) : [0, 0];
  const dashboardHref = user?.username ? `/${user.username}` : "/account";
  const initial = user ? (user.name || user.email || "?").slice(0, 1).toUpperCase() : "";

  return (
    <header className="dn-topbar">
      <AtlasBrand className="dn-topbar__brand" markSize={18} />
      {user && (
        <>
          <span className="dn-topbar__divider" aria-hidden="true">/</span>
          <Link href={dashboardHref} className="dn-topbar__section">
            Workspace
            {pending > 0 && (
              <span className="dn-topbar__badge" title={`${pending} pending review${pending === 1 ? "" : "s"}`}>
                {pending}
              </span>
            )}
          </Link>
          <Link href="/review" className="dn-topbar__section">
            Review
            {waiting > 0 && (
              <span className="dn-topbar__badge" title={`${waiting} waiting for a decision`}>
                {waiting}
              </span>
            )}
          </Link>
        </>
      )}
      <span className="dn-topbar__spacer" />
      <ThemeToggle />
      {user ? (
        <AvatarMenu initial={initial} name={user.name} email={user.email} admin={user.isPlatformAdmin} username={user.username} />
      ) : (
        <Link href="/login">Sign in</Link>
      )}
    </header>
  );
}
