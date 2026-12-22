import type { Session } from "@track0/auth";
import type { AuditEntry } from "@track0/db/audit";
import { recordAudit } from "@track0/db/audit";
import { user } from "@track0/db/schema/auth";
import { team } from "@track0/db/schema/tracker";
import { eq } from "drizzle-orm";

import type { Context } from "./context";
import type { Executor } from "./services/workspaces";

type AuditContext = Pick<Context, "apiKey" | "db" | "request"> & {
  session: Session;
};

/**
 * Records a settings or access change in the workspace's audit log, as
 * the signed-in person (and their API key, when one was used).
 */
export function audit(
  context: AuditContext,
  entry: Pick<AuditEntry, "action" | "data" | "target" | "workspaceId">
) {
  return recordAudit(context.db, {
    ...entry,
    actor: {
      id: context.session.user.id,
      name: context.session.user.name,
      apiKeyId: context.apiKey?.id ?? null,
    },
    request: context.request,
  });
}

/** "Engineering (ENG)", for an entry's target. */
export async function teamName(db: Executor, teamId: string) {
  const [row] = await db
    .select({ name: team.name, key: team.key })
    .from(team)
    .where(eq(team.id, teamId))
    .limit(1);
  return row ? `${row.name} (${row.key})` : null;
}

/** "Bob Kahn (bob@example.com)", for an entry's target. */
export async function personName(db: Executor, userId: string) {
  const [row] = await db
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row ? `${row.name} (${row.email})` : null;
}
