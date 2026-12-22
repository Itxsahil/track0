import {
  comment,
  customField,
  cycle,
  issue,
  label,
  savedView,
} from "@track0/db/schema/tracker";
import { and, eq } from "drizzle-orm";

import type { TeamAccess } from "./access";
import { canSeeTeam } from "./access";
import type { RealtimeEvent } from "./realtime";
import type { Executor } from "./services/workspaces";

/** Who in a workspace may receive an event. */
export type Audience =
  /** Everyone in the workspace. */
  | { kind: "all" }
  /** Everyone but guests (projects, which guests don't see). */
  | { kind: "members" }
  /** People who can see this team. */
  | { kind: "team"; teamId: string }
  /** Only these people (an inbox, a private view). */
  | { kind: "users"; userIds: string[] };

const ALL: Audience = { kind: "all" };
const MEMBERS: Audience = { kind: "members" };

function scopeOf(teamId: string | null | undefined): Audience | undefined {
  if (teamId === undefined) {
    return;
  }
  return teamId === null ? ALL : { kind: "team", teamId };
}

async function issueTeam(db: Executor, workspaceId: string, issueId: string) {
  const [row] = await db
    .select({ teamId: issue.teamId })
    .from(issue)
    .where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  return row?.teamId;
}

async function lookUp(
  db: Executor,
  workspaceId: string,
  event: RealtimeEvent
): Promise<Audience | undefined> {
  switch (event.entity) {
    case "issue": {
      return scopeOf(await issueTeam(db, workspaceId, event.id));
    }
    case "comment": {
      if (event.issueId) {
        return scopeOf(await issueTeam(db, workspaceId, event.issueId));
      }
      const [row] = await db
        .select({ teamId: issue.teamId })
        .from(comment)
        .innerJoin(issue, eq(issue.id, comment.issueId))
        .where(
          and(eq(comment.id, event.id), eq(comment.workspaceId, workspaceId))
        )
        .limit(1);
      return scopeOf(row?.teamId);
    }
    case "cycle": {
      const [row] = await db
        .select({ teamId: cycle.teamId })
        .from(cycle)
        .where(and(eq(cycle.id, event.id), eq(cycle.workspaceId, workspaceId)))
        .limit(1);
      return scopeOf(row?.teamId);
    }
    case "label": {
      const [row] = await db
        .select({ teamId: label.teamId })
        .from(label)
        .where(and(eq(label.id, event.id), eq(label.workspaceId, workspaceId)))
        .limit(1);
      return row ? scopeOf(row.teamId) : undefined;
    }
    case "field": {
      const [row] = await db
        .select({ teamId: customField.teamId })
        .from(customField)
        .where(
          and(
            eq(customField.id, event.id),
            eq(customField.workspaceId, workspaceId)
          )
        )
        .limit(1);
      return row ? scopeOf(row.teamId) : undefined;
    }
    case "view": {
      const [row] = await db
        .select({
          teamId: savedView.teamId,
          shared: savedView.shared,
          ownerId: savedView.ownerId,
        })
        .from(savedView)
        .where(
          and(
            eq(savedView.id, event.id),
            eq(savedView.workspaceId, workspaceId)
          )
        )
        .limit(1);
      if (!row) {
        return;
      }
      if (!row.shared) {
        return { kind: "users", userIds: row.ownerId ? [row.ownerId] : [] };
      }
      return scopeOf(row.teamId);
    }
    default:
      return;
  }
}

/**
 * Works out who may receive an event. Hints on the event (recipientIds,
 * teamId) win; otherwise the entity's team is looked up. Something that
 * can no longer be found (a deleted label, say) goes to everyone but
 * guests: the event carries only an id, and members need it to refresh.
 */
export async function resolveAudience(
  db: Executor,
  workspaceId: string,
  event: RealtimeEvent
): Promise<Audience> {
  if (event.recipientIds) {
    return { kind: "users", userIds: event.recipientIds };
  }
  switch (event.entity) {
    case "member":
      return ALL;
    case "project":
      return MEMBERS;
    case "team":
      return { kind: "team", teamId: event.id };
    case "notification":
      // Without recipients, nobody: an inbox is personal.
      return { kind: "users", userIds: [] };
    default:
      return (
        scopeOf(event.teamId) ??
        (await lookUp(db, workspaceId, event)) ??
        MEMBERS
      );
  }
}

/** Whether someone with this access receives an event for this audience. */
export function canReceive(
  audience: Audience,
  userId: string,
  access: TeamAccess
): boolean {
  switch (audience.kind) {
    case "all":
      return true;
    case "members":
      return access.role !== "guest";
    case "team":
      return canSeeTeam(access, audience.teamId);
    default:
      return audience.userIds.includes(userId);
  }
}

/** What goes over the wire: routing hints stay on the server. */
export function wireEvent(event: RealtimeEvent): string {
  const { teamId: _teamId, recipientIds: _recipientIds, ...rest } = event;
  return JSON.stringify(rest);
}
