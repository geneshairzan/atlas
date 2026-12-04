import type { Metadata } from "next";
import { DocsShell } from "@/components/docs/DocsHeader";
import "@/styles/reader.css";

export const metadata: Metadata = {
  title: { default: "dnotes documentation", template: "%s · dnotes docs" },
  description: "How to use dnotes: workspaces, review, audit, agents and the API.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return <DocsShell title="dnotes docs" home="/docs">{children}</DocsShell>;
}
