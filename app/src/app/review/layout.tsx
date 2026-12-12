import { TopBar } from "@/app/admin/_components/TopBar";
import "@/styles/reader.css";
import "@/styles/diff.css";

/** ATLAS Review shell. Separate from document workspaces: platform top bar, no workspace nav. */
export default function ReviewLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <TopBar />
      <main>{children}</main>
    </>
  );
}
