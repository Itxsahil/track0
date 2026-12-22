import type { Database } from "@track0/db";
import {
  issue,
  issueEvent,
  issueRelation,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import { and, eq, inArray, or, sql } from "drizzle-orm";

import { badRequest, notFound } from "./errors";
import { LEAVE_TRIAGE, lifecycleFor, topOfColumnKey } from "./issues";
import type { Executor } from "./workspaces";

/** A relation as seen from one issue. */
export type RelationKind =
  "blocks" | "blocked_by" | "duplicate_of" | "duplicated_by" | "related";

/** What someone can add from an issue's page. */
export type NewRelationKind = Exclude<RelationKind, "duplicated_by">;

type StoredType = (typeof issueRelation.$inferSelect)["type"];

/** How a relation added from `issueId` is stored. */
function toStored(
  issueId: string,
  otherId: string,
  kind: NewRelationKind
): { from: string; to: string; type: StoredType } {
  switch (kind) {
    case "blocks":
      return { from: issueId, to: otherId, type: "blocks" };
    case "blocked_by":
      return { from: otherId, to: issueId, type: "blocks" };
    case "duplicate_of":
      return { from: issueId, to: otherId, type: "duplicate" };
    case "related":
      return issueId < otherId
        ? { from: issueId, to: otherId, type: "related" }
        : { from: otherId, to: issueId, type: "related" };
    default:
      throw new Error(`Unknown relation: ${kind satisfies never}`);
  }
}

/** How a stored relation reads from one of its two issues. */
function kindFrom(
  viewerId: string,
  row: { issueId: string; type: StoredType }
): RelationKind {
  const outgoing = row.issueId === viewerId;
  switch (row.type) {
    case "blocks":
      return outgoing ? "blocks" : "blocked_by";
    case "duplicate":
      return outgoing ? "duplicate_of" : "duplicated_by";
    default:
      return "related";
  }
}

const relationFields = {
  id: issueRelation.id,
  issueId: issueRelation.issueId,
  relatedIssueId: issueRelation.relatedIssueId,
  type: issueRelation.type,
  createdAt: issueRelation.createdAt,
};

/** An issue's relations, each with the other issue's basics. */
export async function listRelations(
  db: Executor,
  workspaceId: string,
  issueId: string
) {
  const rows = await db
    .select(relationFields)
    .from(issueRelation)
    .where(
      and(
        eq(issueRelation.workspaceId, workspaceId),
        or(
          eq(issueRelation.issueId, issueId),
          eq(issueRelation.relatedIssueId, issueId)
        )
      )
    );
  const otherIds = rows.map((row) =>
    row.issueId === issueId ? row.relatedIssueId : row.issueId
  );
  if (otherIds.length === 0) {
    return [];
  }
  const others = await db
    .select({
      id: issue.id,
      teamId: issue.teamId,
      identifier: sql<string>`${team.key} || '-' || ${issue.number}`,
      title: issue.title,
      stateName: workflowState.name,
      stateCategory: workflowState.category,
      archivedAt: issue.archivedAt,
    })
    .from(issue)
    .innerJoin(team, eq(team.id, issue.teamId))
    .innerJoin(workflowState, eq(workflowState.id, issue.stateId))
    .where(inArray(issue.id, otherIds));
  const byId = new Map(others.map((row) => [row.id, row]));
  return rows.flatMap((row) => {
    const other = byId.get(
      row.issueId === issueId ? row.relatedIssueId : row.issueId
    );
    return other
      ? [
          {
            id: row.id,
            kind: kindFrom(issueId, row),
            createdAt: row.createdAt,
            issue: other,
          },
        ]
      : [];
  });
}

async function issuesInWorkspace(
  tx: Executor,
  workspaceId: string,
  ids: string[]
) {
  const rows = await tx
    .select({
      id: issue.id,
      teamId: issue.teamId,
      stateId: issue.stateId,
      startedAt: issue.startedAt,
      completedAt: issue.completedAt,
      canceledAt: issue.canceledAt,
    })
    .from(issue)
    .where(and(inArray(issue.id, ids), eq(issue.workspaceId, workspaceId)));
  if (rows.length !== new Set(ids).size) {
    throw notFound("Issue");
  }
  return rows;
}

/**
 * Moves an issue marked as a duplicate to its team's "Duplicate" state, if
 * the team has one (a canceled state with that name) and it's still open.
 */
async function closeAsDuplicate(
  tx: Executor,
  current: Awaited<ReturnType<typeof issuesInWorkspace>>[number],
  workspaceId: string,
  actorId: string
) {
  if (current.completedAt || current.canceledAt) {
    return;
  }
  const [duplicateState] = await tx
    .select({ id: workflowState.id })
    .from(workflowState)
    .where(
      and(
        eq(workflowState.teamId, current.teamId),
        eq(workflowState.category, "canceled"),
        sql`lower(${workflowState.name}) = 'duplicate'`
      )
    )
    .limit(1);
  if (!duplicateState) {
    return;
  }
  await tx
    .update(issue)
    .set({
      stateId: duplicateState.id,
      sortOrder: await topOfColumnKey(tx, current.teamId, duplicateState.id),
      ...lifecycleFor("canceled", current, new Date()),
      ...LEAVE_TRIAGE,
    })
    .where(eq(issue.id, current.id));
  await tx.insert(issueEvent).values({
    workspaceId,
    issueId: current.id,
    actorId,
    type: "state_changed",
    data: { from: current.stateId, to: duplicateState.id },
  });
}

export interface AddRelationInput {
  actorId: string;
  issueId: string;
  kind: NewRelationKind;
  relatedIssueId: string;
  workspaceId: string;
}

/** Links two issues; adding a link that exists already changes nothing. */
export function addRelation(db: Database, input: AddRelationInput) {
  if (input.issueId === input.relatedIssueId) {
    return Promise.reject(badRequest("An issue can't be related to itself"));
  }
  return db.transaction(async (tx) => {
    const pair = await issuesInWorkspace(tx, input.workspaceId, [
      input.issueId,
      input.relatedIssueId,
    ]);
    const stored = toStored(input.issueId, input.relatedIssueId, input.kind);
    if (stored.type !== "related") {
      // A blocks B and B blocks A (or two duplicates of each other) is a loop.
      const [inverse] = await tx
        .select({ id: issueRelation.id })
        .from(issueRelation)
        .where(
          and(
            eq(issueRelation.issueId, stored.to),
            eq(issueRelation.relatedIssueId, stored.from),
            eq(issueRelation.type, stored.type)
          )
        )
        .limit(1);
      if (inverse) {
        throw badRequest(
          stored.type === "blocks"
            ? "These issues would block each other"
            : "These issues would be duplicates of each other"
        );
      }
    }
    const [created] = await tx
      .insert(issueRelation)
      .values({
        workspaceId: input.workspaceId,
        issueId: stored.from,
        relatedIssueId: stored.to,
        type: stored.type,
        creatorId: input.actorId,
      })
      .onConflictDoNothing()
      .returning({ id: issueRelation.id });
    if (created) {
      await tx.insert(issueEvent).values([
        {
          workspaceId: input.workspaceId,
          issueId: stored.from,
          actorId: input.actorId,
          type: "relation_added",
          data: {
            kind: kindFrom(stored.from, {
              issueId: stored.from,
              type: stored.type,
            }),
            issueId: stored.to,
          },
        },
        {
          workspaceId: input.workspaceId,
          issueId: stored.to,
          actorId: input.actorId,
          type: "relation_added",
          data: {
            kind: kindFrom(stored.to, {
              issueId: stored.from,
              type: stored.type,
            }),
            issueId: stored.from,
          },
        },
      ]);
      const duplicate = pair.find((row) => row.id === stored.from);
      if (stored.type === "duplicate" && duplicate) {
        await closeAsDuplicate(tx, duplicate, input.workspaceId, input.actorId);
      }
    }
    return {
      issueIds: [stored.from, stored.to],
      relations: await listRelations(tx, input.workspaceId, input.issueId),
    };
  });
}

/** Removes a link between two issues and logs it on both. */
export function removeRelation(
  db: Database,
  input: { actorId: string; relationId: string; workspaceId: string }
) {
  return db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(issueRelation)
      .where(
        and(
          eq(issueRelation.id, input.relationId),
          eq(issueRelation.workspaceId, input.workspaceId)
        )
      )
      .returning();
    if (!removed) {
      throw notFound("Relation");
    }
    await tx.insert(issueEvent).values(
      [removed.issueId, removed.relatedIssueId].map((issueId) => ({
        workspaceId: input.workspaceId,
        issueId,
        actorId: input.actorId,
        type: "relation_removed",
        data: {
          kind: kindFrom(issueId, removed),
          issueId:
            issueId === removed.issueId
              ? removed.relatedIssueId
              : removed.issueId,
        },
      }))
    );
    return {
      id: removed.id,
      issueIds: [removed.issueId, removed.relatedIssueId],
    };
  });
}

/** The two issues a relation joins, for access checks; none if it's gone. */
export async function relationEnds(
  db: Executor,
  workspaceId: string,
  relationId: string
): Promise<string[]> {
  const [row] = await db
    .select({
      issueId: issueRelation.issueId,
      relatedIssueId: issueRelation.relatedIssueId,
    })
    .from(issueRelation)
    .where(
      and(
        eq(issueRelation.id, relationId),
        eq(issueRelation.workspaceId, workspaceId)
      )
    )
    .limit(1);
  return row ? [row.issueId, row.relatedIssueId] : [];
}
