import { AtlasBrand } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/reader/ThemeToggle";

/** Shared header for /docs and /api/docs (reader chrome, fixed links). */
export function DocsShell({ title, home, children }: { title: string; home: string; children: React.ReactNode }) {
  return (
    <div className="dn-shell">
      <input className="dn-toggle" type="checkbox" id="dn-drawer" aria-hidden="true" tabIndex={-1} />
      <header className="dn-header">
        <div className="dn-header__inner">
          <label className="dn-header__icon-btn dn-header__menu" htmlFor="dn-drawer" aria-label="Open navigation">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M3 6h18v2H3V6m0 5h18v2H3v-2m0 5h18v2H3v-2z" /></svg>
          </label>
          <AtlasBrand href={home} section={title} className="dn-header__brand" markSize={18} />
          <div className="dn-header__spacer" />
          <nav className="dn-header__links" aria-label="Docs">
            <a href="/docs" className="dn-header__link">Docs</a>
            <a href="/api/docs" className="dn-header__link">API reference</a>
            <a href="/" className="dn-header__link">Home</a>
          </nav>
          <ThemeToggle />
        </div>
      </header>
      <label className="dn-overlay" htmlFor="dn-drawer" aria-hidden="true" />
      <div className="dn-main">{children}</div>
    </div>
  );
}
