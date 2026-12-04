import { requireUser } from "@/lib/auth";
import { appUrl } from "@/lib/invites";
import { TopBar } from "../admin/_components/TopBar";
import { NewWorkspaceForm } from "./NewWorkspaceForm";

export const metadata = { title: "New workspace" };

export default async function NewWorkspacePage() {
  const user = await requireUser("/new");
  if (!user.canCreateWorkspace) {
    return (
      <>
        <TopBar />
        <main className="dn-page-narrow">
          <h1>New workspace</h1>
          <div className="dn-banner dn-banner--warn">
            Your SENTRA account does not have the <code>workspace:create</code> permission for dnotes. Ask a SENTRA administrator, then sign in again.
          </div>
        </main>
      </>
    );
  }
  return (
    <>
      <TopBar />
      <main className="dn-page-narrow">
        <h1>New workspace</h1>
        <div className="dn-card"><NewWorkspaceForm origin={appUrl()} /></div>
      </main>
    </>
  );
}
