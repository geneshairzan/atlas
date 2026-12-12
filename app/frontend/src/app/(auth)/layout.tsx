import "@/styles/admin.css";
import { AtlasBrand } from "@/components/brand/Logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="dn-topbar">
        <AtlasBrand className="dn-topbar__brand" markSize={18} />
      </header>
      <main className="dn-page-narrow">{children}</main>
    </>
  );
}
