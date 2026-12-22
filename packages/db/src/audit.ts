import type { Database } from "./index";
import { auditLog } from "./schema/tracker";

type Executor = Pick<Database, "insert">;

/** One audit log entry; see the audit_log table. */
export interface AuditEntry {
  action: string;
  actor: {
    apiKeyId?: string | null;
    id: string | null;
    name?: string | null;
  };
  data?: Record<string, unknown>;
  request?: { ip?: string | null; userAgent?: string | null };
  target?: { id?: string | null; name?: string | null; type: string };
  workspaceId: string;
}

/**
 * Writes an audit log entry. A failure is logged rather than thrown: the
 * change it describes has already happened, and refusing it now would be
 * worse than a missing line.
 */
export async function recordAudit(db: Executor, entry: AuditEntry) {
  try {
    await db.insert(auditLog).values({
      workspaceId: entry.workspaceId,
      actorId: entry.actor.id,
      actorName: entry.actor.name ?? null,
      apiKeyId: entry.actor.apiKeyId ?? null,
      action: entry.action,
      targetType: entry.target?.type ?? null,
      targetId: entry.target?.id ?? null,
      targetName: entry.target?.name ?? null,
      data: entry.data ?? {},
      ip: entry.request?.ip ?? null,
      userAgent: entry.request?.userAgent?.slice(0, 500) ?? null,
    });
  } catch (error) {
    console.error(`[audit] could not record ${entry.action}`, error);
  }
}
