import "@/styles/admin.css";
import Link from "next/link";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="dn-topbar">
        <Link href="/" className="dn-topbar__brand">dnotes</Link>
      </header>
      <main className="dn-page-narrow">{children}</main>
    </>
  );
}
