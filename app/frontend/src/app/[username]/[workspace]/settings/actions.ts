"use server";

import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { slugHistory, workspaces, type Workspace } from "@/db/schema";
import { requireWorkspaceAccess, userActor } from "@/lib/access";
import { recordAudit } from "@/lib/audit";
import { requestMeta } from "@/lib/request";
import { checkSlugAvailable } from "@/lib/workspaces";
import { done, fail, type ActionState } from "@/app/admin/_components/action-state";

type Patch = Partial<Pick<Workspace, "name" | "description" | "visibility" | "requireReview" | "allowSelfApproval" | "noindex">>;

/** Apply a patch, audit only changed fields as before/after. */
async function patchWorkspace(owner: string, slug: string, action: string, build: (ws: Workspace) => Patch | string, minRole: "admin" | "owner" = "admin"): Promise<ActionState> {
  const { workspace, user } = await requireWorkspaceAccess(slug, { minRole, restPath: "settings" });
  const patch = build(workspace);
  if (typeof patch === "string") return fail(patch);
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch) as [keyof Patch, unknown][]) {
    if (workspace[k] !== v) { before[k] = workspace[k]; after[k] = v; }
  }
  if (!Object.keys(after).length) return done("No changes.");
  const meta = await requestMeta();
  await db.transaction(async (tx) => {
    await tx.update(workspaces).set(after as Patch).where(eq(workspaces.id, workspace.id));
    await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action, entityType: "workspace", entityId: workspace.id, before, after, meta }, tx);
  });
  revalidatePath(`/${owner}/${slug}`, "layout");
  return done("Saved.");
}

export async function updateGeneralAction(owner: string, slug: string, _prev: ActionState, fd: FormData) {
  const name = String(fd.get("name") ?? "").trim();
  const description = String(fd.get("description") ?? "").trim();
  return patchWorkspace(owner, slug, "workspace.update", () => {
    if (!name || name.length > 80) return "Name is required (up to 80 characters).";
    if (description.length > 500) return "Description is up to 500 characters.";
    return { name, description };
  });
}

export async function updateVisibilityAction(owner: string, slug: string, _prev: ActionState, fd: FormData) {
  const visibility = fd.get("visibility") === "public" ? "public" : "private";
  const noindex = fd.get("noindex") === "on";
  return patchWorkspace(owner, slug, "workspace.visibility.change", () => ({ visibility, noindex }));
}

export async function updateReviewAction(owner: string, slug: string, _prev: ActionState, fd: FormData) {
  const requireReview = fd.get("requireReview") === "on";
  const allowSelfApproval = fd.get("allowSelfApproval") === "on";
  return patchWorkspace(owner, slug, "workspace.review.change", () => ({ requireReview, allowSelfApproval }));
}

export async function changeSlugAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user } = await requireWorkspaceAccess(slug, { minRole: "admin", restPath: "settings" });
  const next = String(fd.get("slug") ?? "").trim().toLowerCase();
  if (next === workspace.slug) return done("No changes.");
  const err = await checkSlugAvailable(next, workspace.id);
  if (err) return fail(err);
  const meta = await requestMeta();
  try {
    await db.transaction(async (tx) => {
      // Reclaiming one of our own old slugs: drop it from history first.
      await tx.delete(slugHistory).where(and(eq(slugHistory.slug, next), eq(slugHistory.workspaceId, workspace.id)));
      await tx.insert(slugHistory).values({ slug: workspace.slug, workspaceId: workspace.id })
        .onConflictDoUpdate({ target: slugHistory.slug, set: { workspaceId: workspace.id } });
      await tx.update(workspaces).set({ slug: next }).where(eq(workspaces.id, workspace.id));
      await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: "workspace.slug.change", entityType: "workspace", entityId: workspace.id,
        before: { slug: workspace.slug }, after: { slug: next }, meta }, tx);
    });
  } catch (e) {
    if ((e as { code?: string }).code === "23505") return fail("This slug is already taken.");
    throw e;
  }
  redirect(`/${owner}/${next}/settings`);
}

export async function deleteWorkspaceAction(owner: string, slug: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const { workspace, user } = await requireWorkspaceAccess(slug, { minRole: "owner", restPath: "settings" });
  if (String(fd.get("confirm") ?? "").trim() !== workspace.slug) return fail(`Type ${workspace.slug} to confirm.`);
  const meta = await requestMeta();
  const deletedAt = new Date();
  await db.transaction(async (tx) => {
    await tx.update(workspaces).set({ deletedAt }).where(eq(workspaces.id, workspace.id));
    await recordAudit({ workspaceId: workspace.id, actor: userActor(user!), action: "workspace.delete", entityType: "workspace", entityId: workspace.id,
      before: { deletedAt: null }, after: { deletedAt: deletedAt.toISOString(), restorableUntil: new Date(deletedAt.getTime() + 30 * 864e5).toISOString() }, meta }, tx);
  });
  redirect("/");
}

/** Fill the default schema template ({{date}}, {{workspace_name}}, {{scope}}). */
async function renderSchemaTemplate(ws: Workspace): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const raw = await readFile(path.join(process.cwd(), "src/lib/templates/schema-page.md"), "utf8");
  const scope = ws.description.trim() || `Knowledge maintained for the ${ws.name} workspace`;
  const values: Record<string, string> = {
    date: new Date().toISOString().slice(0, 10),
    workspace_name: ws.name,
    scope,
  };
  return raw.replace(/\{\{(\w+)\}\}/g, (m, k: string) => values[k] ?? m);
}

/** Admin: create root page `schema` from the default template, through the changeset engine (applies immediately, audited there). */
export async function installSchemaPageAction(owner: string, slug: string, _prev: ActionState, _fd: FormData): Promise<ActionState> {
  const { workspace, user } = await requireWorkspaceAccess(slug, { minRole: "admin", restPath: "settings" });
  const { getLivePage } = await import("@/lib/pages");
  if (await getLivePage(workspace.id, "schema")) return fail("A schema page already exists. Change it through a changeset.");
  let content: string;
  try {
    content = await renderSchemaTemplate(workspace);
  } catch {
    return fail("Schema template file is missing on this server.");
  }
  const { submitChangeset } = await import("@/lib/changesets");
  const { ApiError } = await import("@/lib/access");
  try {
    await submitChangeset(
      workspace,
      userActor(user!),
      { message: "Install default schema page", ops: [{ op: "upsert", path: "schema", content, base_revision: null }] },
      await requestMeta(),
    );
  } catch (e) {
    if (e instanceof ApiError) return fail(e.message);
    throw e;
  }
  revalidatePath(`/${owner}/${slug}`, "layout");
  return done("Schema page installed.");
}
