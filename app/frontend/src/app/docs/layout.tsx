import type { Metadata } from "next";
import { DocsShell } from "@/components/docs/DocsHeader";
import "@/styles/reader.css";

export const metadata: Metadata = {
  title: { default: "ATLAS documentation", template: "%s · ATLAS docs" },
  description: "How to use ATLAS: workspaces, review, audit, agents and the API.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return <DocsShell title="docs" home="/docs">{children}</DocsShell>;
}
