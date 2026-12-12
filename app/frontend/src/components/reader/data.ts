import "server-only";
import { cache } from "react";
import { and, count, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens, attachments, changesets, groups, pages, revisions, users } from "@/db/schema";
import { getWorkspaceTree, type WorkspaceTree } from "@/lib/tree";
import { MAX_PATH_DEPTH, validatePathSegment } from "@/lib/slug";
import { buildFolders, findFolder, folderOrder, folderPrefixes } from "@/lib/folders";
import {
  extractAttachmentIds,
  extractPageLinks,
  glossaryTermFromPage,
  pagePathToUrl,
  type AttachmentMeta,
  type GlossaryTerm,
} from "@/lib/markdown";

export const getTree = cache((workspaceId: string) => getWorkspaceTree(workspaceId));

export type NavEntry = { path: string; url: string; title: string };

/** Flat reading order (navigation.footer): home, root pages, then per group: landing, folders (depth-first), pages. */
export function navOrder(ws: string, tree: WorkspaceTree, base = "/w"): NavEntry[] {
  const out: NavEntry[] = [];
  out.push({ path: "index", url: pagePathToUrl(ws, "index", "", base), title: tree.root.index?.title ?? "Home" });
  for (const p of tree.root.pages) out.push({ path: p.path, url: pagePathToUrl(ws, p.path, "", base), title: p.title });
  for (const g of tree.groups) {
    out.push({ path: `${g.slug}/index`, url: pagePathToUrl(ws, `${g.slug}/index`, "", base), title: g.index?.title ?? g.name });
    for (const p of folderOrder(buildFolders(g.slug, g.pages))) out.push({ path: p.path, url: pagePathToUrl(ws, p.path, "", base), title: p.title });
  }
  return out;
}

/** Set of linkable paths: live pages plus group and folder landings ("g/index", "g/f/index") and home ("index"). */
export function existingPaths(tree: WorkspaceTree): Set<string> {
  const s = new Set<string>(["index"]);
  if (tree.root.index) s.add(tree.root.index.path);
  for (const p of tree.root.pages) s.add(p.path);
  for (const g of tree.groups) {
    s.add(`${g.slug}/index`);
    s.add(g.slug); // wikilink [[group]] -> landing
    for (const p of g.pages) s.add(p.path);
    for (const f of folderPrefixes(buildFolders(g.slug, g.pages))) {
      s.add(`${f}/index`);
      s.add(f);
    }
  }
  return s;
}

export type ReaderRoute =
  | { kind: "page"; path: string }
  | { kind: "group"; groupSlug: string }
  | { kind: "folder"; groupSlug: string; prefix: string }
  | { kind: "home" }
  | { kind: "redirect"; to: string }
  | { kind: "notfound" };

/**
 * URL segments -> what to show.
 *  []            home: root "index" page or empty state
 *  [g]           group landing (g/index or auto list) when group g exists; else root page g
 *  [g, "index"]  redirect to /ws/g
 *  [g, ..., p]   folder landing (g/.../p/index or auto list) when folder g/.../p exists; else page g/.../p
 *  [..., "index"] redirect to the parent URL
 */
export function resolveRoute(ws: string, tree: WorkspaceTree, segments: string[], base = "/w"): ReaderRoute {
  const segs = segments.map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
  if (segs.some((s) => validatePathSegment(s))) return { kind: "notfound" };
  if (segs.length === 0) return tree.root.index ? { kind: "page", path: "index" } : { kind: "home" };
  if (segs.length > MAX_PATH_DEPTH) return { kind: "notfound" };
  if (segs.at(-1) === "index") return { kind: "redirect", to: [`${base}/${ws}`, ...segs.slice(0, -1)].join("/") };
  const g = tree.groups.find((x) => x.slug === segs[0]);
  if (segs.length === 1) {
    if (g) return g.index ? { kind: "page", path: `${g.slug}/index` } : { kind: "group", groupSlug: g.slug };
    return { kind: "page", path: segs[0] };
  }
  const path = segs.join("/");
  const folder = g ? findFolder(buildFolders(g.slug, g.pages), path) : null;
  if (g && folder) return folder.index ? { kind: "page", path: `${path}/index` } : { kind: "folder", groupSlug: g.slug, prefix: path };
  return { kind: "page", path };
}

/** Terms from live pages in the group with slug "glossary". */
export const getGlossary = cache(async (workspaceId: string): Promise<GlossaryTerm[]> => {
  const rows = await db
    .select({ path: pages.path, slug: pages.slug, content: revisions.content })
    .from(pages)
    .innerJoin(groups, eq(groups.id, pages.groupId))
    .innerJoin(revisions, eq(revisions.id, pages.headRevisionId))
    .where(and(eq(pages.workspaceId, workspaceId), eq(groups.slug, "glossary"), isNull(pages.deletedAt), ne(pages.slug, "index")));
  return rows.map((r) => glossaryTermFromPage(r.path, r.slug, r.content)).filter((t): t is GlossaryTerm => !!t);
});

/** Metadata for att:<uuid> references found in content (only this workspace's attachments). */
export async function getAttachmentMeta(workspaceId: string, content: string): Promise<Map<string, AttachmentMeta>> {
  const ids = extractAttachmentIds(content);
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: attachments.id, filename: attachments.filename, mime: attachments.mime, size: attachments.size })
    .from(attachments)
    .where(and(eq(attachments.workspaceId, workspaceId), inArray(attachments.id, ids)));
  return new Map(rows.map((r) => [r.id.toLowerCase(), { filename: r.filename, mime: r.mime, size: r.size }]));
}

/** Live pages that link to `path`. Candidate filter in SQL (content mentions the slug), exact check in JS. */
export async function getBacklinks(workspaceId: string, path: string): Promise<{ path: string; title: string }[]> {
  const slug = path.endsWith("/index") ? path.slice(0, -"/index".length).split("/").pop()! : path.split("/").pop()!;
  const needle = slug === "index" ? "index" : slug;
  const rows = await db
    .select({ path: pages.path, title: pages.title, content: revisions.content })
    .from(pages)
    .innerJoin(revisions, eq(revisions.id, pages.headRevisionId))
    .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt), ne(pages.path, path), sql`position(${needle} in ${revisions.content}) > 0`))
    .limit(500);
  const groupLanding = path.endsWith("/index") ? path.slice(0, -"/index".length) : null;
  return rows
    .filter((r) => {
      const links = extractPageLinks(r.content, r.path);
      return links.includes(path) || (groupLanding !== null && links.includes(groupLanding));
    })
    .map(({ path, title }) => ({ path, title }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

export type RevisionInfo = {
  number: number;
  createdAt: Date;
  changesetNumber: number;
  message: string;
  authorType: "user" | "token" | "system";
  authorLabel: string;
};

/** Revision history for a page id, newest first. */
export async function getRevisionList(pageId: string): Promise<(RevisionInfo & { id: string; deleted: boolean; path: string })[]> {
  const rows = await db
    .select({
      id: revisions.id,
      number: revisions.number,
      createdAt: revisions.createdAt,
      deleted: revisions.deleted,
      path: revisions.path,
      changesetNumber: changesets.number,
      message: changesets.message,
      authorType: changesets.authorType,
      userEmail: users.email,
      tokenName: apiTokens.name,
    })
    .from(revisions)
    .innerJoin(changesets, eq(changesets.id, revisions.changesetId))
    .leftJoin(users, eq(users.id, changesets.authorUserId))
    .leftJoin(apiTokens, eq(apiTokens.id, changesets.authorTokenId))
    .where(eq(revisions.pageId, pageId))
    .orderBy(desc(revisions.number));
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    createdAt: r.createdAt,
    deleted: r.deleted,
    path: r.path,
    changesetNumber: r.changesetNumber,
    message: r.message,
    authorType: r.authorType,
    authorLabel: r.authorType === "token" ? `token:${r.tokenName ?? "revoked"}` : r.userEmail ?? "system",
  }));
}

export async function getRevisionInfo(revisionId: string): Promise<RevisionInfo | null> {
  const [r] = await db
    .select({
      number: revisions.number,
      createdAt: revisions.createdAt,
      changesetNumber: changesets.number,
      message: changesets.message,
      authorType: changesets.authorType,
      userEmail: users.email,
      tokenName: apiTokens.name,
    })
    .from(revisions)
    .innerJoin(changesets, eq(changesets.id, revisions.changesetId))
    .leftJoin(users, eq(users.id, changesets.authorUserId))
    .leftJoin(apiTokens, eq(apiTokens.id, changesets.authorTokenId))
    .where(eq(revisions.id, revisionId))
    .limit(1);
  if (!r) return null;
  return {
    number: r.number,
    createdAt: r.createdAt,
    changesetNumber: r.changesetNumber,
    message: r.message,
    authorType: r.authorType,
    authorLabel: r.authorType === "token" ? `token:${r.tokenName ?? "revoked"}` : r.userEmail ?? "system",
  };
}

/** Page row by path, live first, else the most recently deleted one (for history). */
export async function findPageForHistory(workspaceId: string, path: string) {
  const [p] = await db
    .select()
    .from(pages)
    .where(and(eq(pages.workspaceId, workspaceId), eq(pages.path, path)))
    .orderBy(sql`${pages.deletedAt} is not null`, desc(pages.updatedAt))
    .limit(1);
  return p ?? null;
}

export async function pendingChangesetCount(workspaceId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(changesets)
    .where(and(eq(changesets.workspaceId, workspaceId), eq(changesets.status, "pending")));
  return r?.n ?? 0;
}

const fmt = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
export const formatDateTime = (d: Date) => `${fmt.format(d)} UTC`;
const fmtDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" });
export const formatDate = (d: Date) => fmtDate.format(d);
