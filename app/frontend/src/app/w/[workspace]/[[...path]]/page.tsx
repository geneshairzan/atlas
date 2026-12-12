import { redirect } from "next/navigation";
import { findWorkspaceBySlug } from "@/lib/access";
import { getWorkspaceOwnerUsername, workspacePath } from "@/lib/workspace-owner";

type Props = { params: Promise<{ workspace: string; path?: string[] }>; searchParams?: Promise<Record<string, string | string[] | undefined>> };

/** Legacy /w/{slug}/... -> canonical /{owner}/{slug}/... (strips legacy _/ system prefix). */
export default async function LegacyWorkspaceRedirect({ params, searchParams }: Props) {
  const { workspace: slug, path = [] } = await params;
  const sp = searchParams ? await searchParams : {};
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) {
    if (Array.isArray(v)) v.forEach((x) => x !== undefined && qs.append(k, x));
    else if (v !== undefined) qs.append(k, v);
  }
  const q = qs.toString() ? `?${qs.toString()}` : "";
  const { workspace, redirectTo } = await findWorkspaceBySlug(slug);
  if (workspace) {
    const owner = await getWorkspaceOwnerUsername(workspace);
    const rest = [...path];
    if (rest[0] === "_") rest.shift();
    const suffix = rest.length ? `/${rest.map(encodeURIComponent).join("/")}` : "";
    const target = `${workspacePath(owner, workspace.slug)}${suffix}${q}`;
    // Orphaned workspace (no owner username): canonical is /w/... itself; avoid a self-redirect loop.
    if (target !== `/w/${slug}${path.length ? `/${path.join("/")}` : ""}${q}`) redirect(target);
    const { notFound } = await import("next/navigation");
    notFound();
  }
  if (redirectTo) {
    const r = await findWorkspaceBySlug(redirectTo);
    if (r.workspace) {
      const owner = await getWorkspaceOwnerUsername(r.workspace);
      const rest = [...path];
      if (rest[0] === "_") rest.shift();
      const suffix = rest.length ? `/${rest.map(encodeURIComponent).join("/")}` : "";
      redirect(`${workspacePath(owner, r.workspace.slug)}${suffix}${q}`);
    }
    redirect(`/w/${redirectTo}`);
  }
  const { notFound } = await import("next/navigation");
  notFound();
}
