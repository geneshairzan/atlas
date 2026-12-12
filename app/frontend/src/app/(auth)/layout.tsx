import "@/styles/admin.css";
import { AtlasBrand } from "@/components/brand/Logo";
import { ThemeToggle } from "@/components/reader/ThemeToggle";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="dn-topbar">
        <AtlasBrand className="dn-topbar__brand" markSize={18} />
        <span className="dn-topbar__spacer" />
        <ThemeToggle />
      </header>
      <main className="dn-page-narrow">{children}</main>
    </>
  );
}
