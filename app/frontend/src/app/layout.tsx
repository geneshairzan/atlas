import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "ATLAS", template: "%s · ATLAS" },
  description: "Knowledge workspaces and RFC review in one place: written by agents, reviewed like code.",
};

// Theme: data-theme="light" | "dark" on <html>. ATLAS is dark by default.
// Read before paint from localStorage("atlas-theme"); the toggle writes the same key.
const themeScript = `try{var t=localStorage.getItem("atlas-theme")||"dark";document.documentElement.dataset.theme=t}catch(e){document.documentElement.dataset.theme="dark"}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
