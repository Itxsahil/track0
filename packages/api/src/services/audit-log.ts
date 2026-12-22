import { ORPCError } from "@orpc/server";
import { apiKey, auditLog } from "@track0/db/schema/tracker";
import type { SQL } from "drizzle-orm";
import { and, desc, eq, like, sql } from "drizzle-orm";

import type { Executor, WorkspaceRole } from "./workspaces";

/** The areas the log can be filtered by: an action's part before the dot. */
export const AUDIT_AREAS = [
  "workspace",
  "member",
  "team",
  "workflow",
  "label",
  "field",
  "api_key",
  "agent",
  "webhook",
  "integration",
  "import",
  "sso",
  "automation",
] as const;

export type AuditArea = (typeof AUDIT_AREAS)[number];

const DEFAULT_LIMIT = 50;

export function assertCanReadAuditLog(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can read the audit log",
    });
  }
}

/**
 * The cursor is the last entry's id. Comparing against that row inside
 * Postgres keeps the timestamp's full microsecond precision; a JavaScript
 * date would round it to milliseconds and skip or repeat entries made in
 * the same millisecond.
 */
const CURSOR_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Newest first, a page at a time, filtered by area and person. */
export async function listAuditLog(
  db: Executor,
  input: {
    actorId?: string;
    area?: AuditArea;
    cursor?: string;
    limit?: number;
    workspaceId: string;
  }
) {
  const limit = input.limit ?? DEFAULT_LIMIT;
  const filters: SQL[] = [eq(auditLog.workspaceId, input.workspaceId)];
  if (input.area) {
    filters.push(like(auditLog.action, `${input.area}.%`));
  }
  if (input.actorId) {
    filters.push(eq(auditLog.actorId, input.actorId));
  }
  if (input.cursor) {
    if (!CURSOR_PATTERN.test(input.cursor)) {
      throw new ORPCError("BAD_REQUEST", { message: "That cursor is invalid" });
    }
    filters.push(
      sql`(${auditLog.createdAt}, ${auditLog.id}) < (select created_at, id from ${auditLog} where id = ${input.cursor})`
    );
  }
  const rows = await db
    .select({
      id: auditLog.id,
      createdAt: auditLog.createdAt,
      action: auditLog.action,
      actorId: auditLog.actorId,
      actorName: auditLog.actorName,
      apiKeyName: apiKey.name,
      apiKeyPrefix: apiKey.prefix,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      targetName: auditLog.targetName,
      data: auditLog.data,
      ip: auditLog.ip,
      userAgent: auditLog.userAgent,
    })
    .from(auditLog)
    .leftJoin(apiKey, eq(apiKey.id, auditLog.apiKeyId))
    .where(and(...filters))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    entries: page,
    nextCursor: rows.length > limit && last ? last.id : null,
  };
}
