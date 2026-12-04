import Link from "next/link";
import { getSessionUser } from "@/lib/auth";
import { AtlasBrand } from "@/components/brand/Logo";
import "@/styles/admin.css";

/** Header for platform pages (home, dashboard, new workspace, admin). Workspace pages use the reader shell. */
export async function TopBar() {
  const user = await getSessionUser();
  return (
    <header className="dn-topbar">
      <AtlasBrand className="dn-topbar__brand" markSize={18} />
      <span className="dn-topbar__spacer" />
      {user ? (
        <>
          {user.canCreateWorkspace && <Link href="/new">New workspace</Link>}
          <Link href={user.username ? `/${user.username}` : "/account"}>Dashboard</Link>
          <Link href="/account">Account</Link>
          {user.isPlatformAdmin && <Link href="/admin">Admin</Link>}
          <span className="dn-topbar__who" title={user.email}>{user.name}</span>
          <form action="/logout" method="post">
            <button type="submit" className="dn-linkbtn">Sign out</button>
          </form>
        </>
      ) : (
        <Link href="/login">Sign in</Link>
      )}
    </header>
  );
}
