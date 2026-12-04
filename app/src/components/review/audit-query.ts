import "server-only";
import { and, desc, eq, gte, ilike, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, changesets } from "@/db/schema";

export type AuditFilters = {
  actor?: string; // substring of actor label (email or token:name)
  action?: string; // prefix, e.g. "page." or "changeset.approve"
  path?: string; // substring of page path / entity id
  from?: string; // YYYY-MM-DD (UTC, inclusive)
  to?: string; // YYYY-MM-DD (UTC, inclusive)
};

export type AuditRow = {
  id: number;
  ts: Date;
  actorType: "user" | "token" | "system";
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  changesetId: string | null;
  changesetNumber: number | null;
  ip: string | null;
  userAgent: string | null;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const esc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function parseAuditFilters(sp: URLSearchParams | Record<string, string | string[] | undefined>): AuditFilters {
  const get = (k: string) => {
    const v = sp instanceof URLSearchParams ? sp.get(k) : sp[k];
    const s = Array.isArray(v) ? v[0] : v;
    return s && s.trim() ? s.trim().slice(0, 200) : undefined;
  };
  const from = get("from");
  const to = get("to");
  return {
    actor: get("actor"),
    action: get("action"),
    path: get("path"),
    from: from && DATE_RE.test(from) ? from : undefined,
    to: to && DATE_RE.test(to) ? to : undefined,
  };
}

function where(workspaceId: string, f: AuditFilters, beforeId?: number): SQL | undefined {
  const parts: (SQL | undefined)[] = [eq(auditEvents.workspaceId, workspaceId)];
  if (f.actor) parts.push(ilike(auditEvents.actorLabel, `%${esc(f.actor)}%`));
  if (f.action) parts.push(ilike(auditEvents.action, `${esc(f.action)}%`));
  if (f.path) {
    const pat = `%${esc(f.path)}%`;
    parts.push(
      or(
        ilike(auditEvents.entityId, pat),
        sql`${auditEvents.before}->>'path' ilike ${pat}`,
        sql`${auditEvents.after}->>'path' ilike ${pat}`,
        sql`${auditEvents.after}->>'new_path' ilike ${pat}`,
      ),
    );
  }
  if (f.from) parts.push(gte(auditEvents.ts, new Date(`${f.from}T00:00:00Z`)));
  if (f.to) parts.push(lt(auditEvents.ts, new Date(new Date(`${f.to}T00:00:00Z`).getTime() + 864e5)));
  if (beforeId !== undefined) parts.push(lt(auditEvents.id, beforeId));
  return and(...parts);
}

const columns = {
  id: auditEvents.id,
  ts: auditEvents.ts,
  actorType: auditEvents.actorType,
  actorLabel: auditEvents.actorLabel,
  action: auditEvents.action,
  entityType: auditEvents.entityType,
  entityId: auditEvents.entityId,
  before: auditEvents.before,
  after: auditEvents.after,
  changesetId: auditEvents.changesetId,
  changesetNumber: changesets.number,
  ip: auditEvents.ip,
  userAgent: auditEvents.userAgent,
};

/** Newest first, offset pagination (UI). */
export async function queryAudit(workspaceId: string, f: AuditFilters, page: number, pageSize = 50): Promise<{ rows: AuditRow[]; total: number }> {
  const w = where(workspaceId, f);
  const [rows, [{ total }]] = await Promise.all([
    db
      .select(columns)
      .from(auditEvents)
      .leftJoin(changesets, eq(changesets.id, auditEvents.changesetId))
      .where(w)
      .orderBy(desc(auditEvents.id))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db.select({ total: sql<number>`count(*)::int` }).from(auditEvents).where(w),
  ]);
  return { rows: rows as AuditRow[], total };
}

/** Newest first, keyset pagination (export / API). Yields batches until done. */
export async function* iterateAudit(workspaceId: string, f: AuditFilters, batch = 1000, startBeforeId?: number): AsyncGenerator<AuditRow[]> {
  let beforeId: number | undefined = startBeforeId;
  for (;;) {
    const rows = (await db
      .select(columns)
      .from(auditEvents)
      .leftJoin(changesets, eq(changesets.id, auditEvents.changesetId))
      .where(where(workspaceId, f, beforeId))
      .orderBy(desc(auditEvents.id))
      .limit(batch)) as AuditRow[];
    if (rows.length === 0) return;
    yield rows;
    if (rows.length < batch) return;
    beforeId = rows[rows.length - 1].id;
  }
}

export const CSV_HEADER = ["id", "ts_utc", "actor_type", "actor", "action", "entity_type", "entity_id", "changeset", "ip", "user_agent", "before", "after"];

/** RFC 4180 field quoting. Leading =,+,-,@ are prefixed with ' to stop spreadsheet formula injection. */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = typeof v === "string" ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(r: AuditRow): string {
  return [
    r.id,
    r.ts.toISOString(),
    r.actorType,
    r.actorLabel,
    r.action,
    r.entityType,
    r.entityId,
    r.changesetNumber !== null ? `#${r.changesetNumber}` : "",
    r.ip,
    r.userAgent,
    r.before,
    r.after,
  ]
    .map(csvField)
    .join(",");
}

export function jsonRow(r: AuditRow) {
  return {
    id: r.id,
    ts: r.ts.toISOString(),
    actor_type: r.actorType,
    actor: r.actorLabel,
    action: r.action,
    entity_type: r.entityType,
    entity_id: r.entityId,
    changeset_id: r.changesetId,
    changeset_number: r.changesetNumber,
    ip: r.ip,
    user_agent: r.userAgent,
    before: r.before,
    after: r.after,
  };
}
