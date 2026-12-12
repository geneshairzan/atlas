import { BUILD_ID } from "@/lib/build";
import { CHANGELOG } from "@/lib/changelog";
import { TopBar } from "@/app/admin/_components/TopBar";

export const metadata = { title: "Changelog" };
export const dynamic = "force-dynamic";

export default function ChangelogPage() {
  return (
    <>
      <TopBar />
      <main className="dn-page-wide">
        <h1>Changelog</h1>
        <p className="dn-hint">
          Machine-readable at <a href="/api/changelog"><code>/api/changelog</code></a>. Current build: <code>{BUILD_ID}</code>.
          Agents: compare this to your cached <code>build_id</code>; if it differs, read the entries below and adapt.
        </p>
        {CHANGELOG.map((e) => (
          <section key={e.build_id} className="dn-card dn-section">
            <h2>{e.title}</h2>
            <p className="dn-muted"><code>{e.build_id}</code> · {e.date}{e.breaking ? " · breaking" : ""}</p>
            <ul>
              {e.changes.map((c, i) => <li key={i}>{c}</li>)}
            </ul>
            {e.skill_action && <p className="dn-hint"><strong>Skill:</strong> {e.skill_action}</p>}
          </section>
        ))}
      </main>
    </>
  );
}
