import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: { default: "dnotes", template: "%s · dnotes" } };

// Theme: data-theme="light" | "dark" on <html>, set before paint from localStorage("dn-theme") or system preference.
const themeScript = `try{var t=localStorage.getItem("dn-theme");if(!t){t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"}document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
