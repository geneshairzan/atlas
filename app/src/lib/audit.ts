import { db, type Tx } from "@/db";
import { auditEvents } from "@/db/schema";
import type { RequestMeta } from "./request";

export type Actor =
  | { type: "user"; id: string; label: string }
  | { type: "token"; id: string; label: string }
  | { type: "system"; id?: null; label: string };

export type AuditInput = {
  workspaceId: string | null;
  actor: Actor;
  /** dotted verb, e.g. "page.update", "workspace.visibility.change", "changeset.approve" */
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  changesetId?: string | null;
  meta?: RequestMeta;
};

/** Append one audit event. Pass `tx` to write inside the same transaction as the change. */
export async function recordAudit(e: AuditInput, tx?: Tx) {
  await (tx ?? db).insert(auditEvents).values({
    workspaceId: e.workspaceId,
    actorType: e.actor.type,
    actorId: e.actor.id ?? null,
    actorLabel: e.actor.label,
    action: e.action,
    entityType: e.entityType,
    entityId: e.entityId ?? null,
    before: e.before ?? null,
    after: e.after ?? null,
    changesetId: e.changesetId ?? null,
    ip: e.meta?.ip ?? null,
    userAgent: e.meta?.userAgent ?? null,
  });
}
