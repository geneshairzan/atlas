import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { baseUsername } from "@/lib/usernames";
import { ActionForm } from "@/app/admin/_components/ActionForm";
import { TopBar } from "@/app/admin/_components/TopBar";
import { setUsernameAction } from "@/app/account/actions";

export const dynamic = "force-dynamic";

export default async function UsernamePage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const user = await requireUser("/username");
  if (user.username) redirect((await searchParams).next || "/");
  const sp = await searchParams;
  const suggested = baseUsername(user.name, user.email);
  return (
    <>
      <TopBar />
      <main className="dn-page-wide">
        <h1>Choose your username</h1>
        <p className="dn-hint">This becomes your public handle and workspace URL prefix.</p>
        <div className="dn-card dn-section">
          <ActionForm action={setUsernameAction} submitLabel="Save username">
            <input type="hidden" name="next" value={sp.next || "/"} />
            <div className="dn-field">
              <label htmlFor="username">Username</label>
              <input id="username" name="username" required defaultValue={suggested} maxLength={40} className="dn-input" />
            </div>
          </ActionForm>
        </div>
      </main>
    </>
  );
}
