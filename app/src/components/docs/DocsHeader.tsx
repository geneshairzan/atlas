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
          <a className="dn-header__brand" href={home}>
            <span className="dn-header__logo" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M19 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2m-1 18H6V4h12v16M8 6h8v2H8V6m0 4h8v2H8v-2m0 4h5v2H8v-2z" /></svg>
            </span>
            <span className="dn-header__name">{title}</span>
          </a>
          <div className="dn-header__spacer" />
          <nav className="dn-header__links" aria-label="Docs">
            <a href="/docs" className="dn-header__link">Docs</a>
            <a href="/api/docs" className="dn-header__link">API reference</a>
            <a href="/" className="dn-header__link">dnotes</a>
          </nav>
          <ThemeToggle />
        </div>
      </header>
      <label className="dn-overlay" htmlFor="dn-drawer" aria-hidden="true" />
      <div className="dn-main">{children}</div>
    </div>
  );
}
