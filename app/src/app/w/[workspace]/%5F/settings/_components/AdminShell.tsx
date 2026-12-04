import Link from "next/link";
import type { Role } from "@/db/schema";
import "@/styles/admin.css";

const TABS = [
  { key: "settings", label: "General" },
  { key: "members", label: "Members" },
  { key: "tokens", label: "API keys" },
  { key: "groups", label: "Groups" },
] as const;

export type AdminTab = (typeof TABS)[number]["key"];

/** Two-column settings layout with tab nav. Rendered inside the workspace shell. */
export function AdminShell({ slug, name, tab, role, children }: { slug: string; name: string; tab: AdminTab; role: Role | null; children: React.ReactNode }) {
  return (
    <div className="dn-settings">
      <nav className="dn-settings__nav" aria-label="Workspace settings">
        <div className="dn-settings__title">{name}</div>
        {TABS.map((t) => (
          <Link key={t.key} href={`/w/${slug}/_/${t.key}`} aria-current={t.key === tab ? "page" : undefined}>{t.label}</Link>
        ))}
        <Link href={`/w/${slug}`} className="dn-muted">← Back to workspace</Link>
        {role && <span className="dn-hint" style={{ padding: ".4rem .6rem" }}>Your role: {role}</span>}
      </nav>
      <div>{children}</div>
    </div>
  );
}
