import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { issue, issueEvent, workflowState } from "@track0/db/schema/tracker";
import { and, asc, eq, inArray, sql } from "drizzle-orm";

import { badRequest, isUniqueViolation, notFound } from "./errors";
import type { Executor, WorkspaceRole } from "./workspaces";

type StateCategory = (typeof workflowState.$inferSelect)["category"];

/** Columns on a board run in this order; states sort inside their category. */
export const CATEGORY_ORDER: readonly StateCategory[] = [
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
];

const COLOR = /^#[0-9a-f]{6}$/iu;

export function assertCanEditWorkflow(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can change workflows",
    });
  }
}

function categoryRank(category: StateCategory) {
  return CATEGORY_ORDER.indexOf(category);
}

/** The team's states in board order, with how many issues each holds. */
export function listWorkflow(
  db: Executor,
  workspaceId: string,
  teamId: string
) {
  return db
    .select({
      id: workflowState.id,
      name: workflowState.name,
      category: workflowState.category,
      color: workflowState.color,
      position: workflowState.position,
      issueCount: sql<number>`(
        select count(*)::int from ${issue}
        where ${issue.stateId} = ${workflowState.id}
      )`,
    })
    .from(workflowState)
    .where(
      and(
        eq(workflowState.workspaceId, workspaceId),
        eq(workflowState.teamId, teamId)
      )
    )
    .orderBy(asc(workflowState.position));
}

async function teamStates(tx: Executor, workspaceId: string, teamId: string) {
  const rows = await tx
    .select()
    .from(workflowState)
    .where(
      and(
        eq(workflowState.workspaceId, workspaceId),
        eq(workflowState.teamId, teamId)
      )
    )
    .orderBy(asc(workflowState.position))
    .for("update");
  if (rows.length === 0) {
    throw notFound("Team");
  }
  return rows;
}

/**
 * Writes positions 0..n for the given order, keeping each category's
 * states together in CATEGORY_ORDER. One UPDATE for all of them.
 */
async function writeOrder(
  tx: Executor,
  ordered: { category: StateCategory; id: string }[]
) {
  const sorted = [...ordered].sort(
    (left, right) => categoryRank(left.category) - categoryRank(right.category)
  );
  if (sorted.length === 0) {
    return;
  }
  const cases = sorted.map(
    (state, position) => sql`when ${state.id}::uuid then ${position}::int`
  );
  await tx
    .update(workflowState)
    .set({
      position: sql`case ${workflowState.id} ${sql.join(cases, sql` `)} end`,
    })
    .where(
      inArray(
        workflowState.id,
        sorted.map((state) => state.id)
      )
    );
}

/**
 * The started, completed and canceled times for moving into a category,
 * as SQL, so many issues move in one UPDATE. Matches lifecycleFor.
 */
function lifecycleSql(category: StateCategory, now: Date) {
  switch (category) {
    case "backlog":
    case "unstarted":
      return { startedAt: null, completedAt: null, canceledAt: null };
    case "started":
      return {
        startedAt: sql`coalesce(${issue.startedAt}, ${now})`,
        completedAt: null,
        canceledAt: null,
      };
    case "completed":
      return {
        startedAt: sql`coalesce(${issue.startedAt}, ${now})`,
        completedAt: now,
        canceledAt: null,
      };
    default:
      return { completedAt: null, canceledAt: now };
  }
}

function validColor(color: string) {
  if (!COLOR.test(color)) {
    throw badRequest("Colors look like #5e6ad2");
  }
  return color.toLowerCase();
}

function renameConflict(error: unknown, name: string): never {
  if (isUniqueViolation(error)) {
    throw badRequest(`The team already has a state called "${name}"`);
  }
  throw error;
}

export interface CreateStateInput {
  category: StateCategory;
  color: string;
  name: string;
  teamId: string;
  workspaceId: string;
}

/** Adds a state at the end of its category. */
export async function createState(db: Database, input: CreateStateInput) {
  const color = validColor(input.color);
  try {
    return await db.transaction(async (tx) => {
      const states = await teamStates(tx, input.workspaceId, input.teamId);
      const [created] = await tx
        .insert(workflowState)
        .values({
          workspaceId: input.workspaceId,
          teamId: input.teamId,
          name: input.name,
          category: input.category,
          color,
          position: states.length,
        })
        .returning();
      if (!created) {
        throw new Error("State insert returned no row");
      }
      // Stable sort: it lands after the others in its category.
      await writeOrder(tx, [...states, created]);
      return created;
    });
  } catch (error) {
    return renameConflict(error, input.name);
  }
}

async function findState(tx: Executor, workspaceId: string, stateId: string) {
  const [row] = await tx
    .select()
    .from(workflowState)
    .where(
      and(
        eq(workflowState.id, stateId),
        eq(workflowState.workspaceId, workspaceId)
      )
    )
    .limit(1);
  if (!row) {
    throw notFound("State");
  }
  return row;
}

/** Renames or recolors a state. Its category doesn't change. */
export async function updateState(
  db: Database,
  input: { color?: string; name?: string; stateId: string; workspaceId: string }
) {
  await findState(db, input.workspaceId, input.stateId);
  try {
    const [updated] = await db
      .update(workflowState)
      .set({
        name: input.name,
        color: input.color === undefined ? undefined : validColor(input.color),
      })
      .where(eq(workflowState.id, input.stateId))
      .returning();
    return updated;
  } catch (error) {
    return renameConflict(error, input.name ?? "");
  }
}

/**
 * Sets the order of a team's states. Every state must be listed once, and
 * each category's states stay together in category order.
 */
export function reorderStates(
  db: Database,
  input: { stateIds: string[]; teamId: string; workspaceId: string }
) {
  return db.transaction(async (tx) => {
    const states = await teamStates(tx, input.workspaceId, input.teamId);
    const byId = new Map(states.map((state) => [state.id, state]));
    const ordered = input.stateIds.map((id) => byId.get(id));
    if (
      input.stateIds.length !== states.length ||
      new Set(input.stateIds).size !== states.length ||
      ordered.some((state) => state === undefined)
    ) {
      throw badRequest("List every state of the team once");
    }
    const ranks = ordered.map((state) =>
      state ? categoryRank(state.category) : 0
    );
    if (
      ranks.some((rank, index) => index > 0 && rank < (ranks[index - 1] ?? 0))
    ) {
      throw badRequest(
        "States stay grouped by category: backlog, unstarted, started, completed, canceled"
      );
    }
    await writeOrder(
      tx,
      ordered.flatMap((state) => (state ? [state] : []))
    );
    return { teamId: input.teamId };
  });
}

/**
 * Deletes a state after moving its issues to another state of the same
 * team. Each move is recorded as a state change, and the issues' started,
 * completed and canceled times follow the new state's category. A team
 * keeps at least one state in every category.
 */
export function deleteState(
  db: Database,
  input: {
    actorId: string;
    moveToStateId: string;
    stateId: string;
    workspaceId: string;
  }
) {
  return db.transaction(async (tx) => {
    const doomed = await findState(tx, input.workspaceId, input.stateId);
    const states = await teamStates(tx, input.workspaceId, doomed.teamId);
    const target = states.find((state) => state.id === input.moveToStateId);
    if (!target || target.id === doomed.id) {
      throw badRequest("Move its issues to another state of the same team");
    }
    const sameCategory = states.filter(
      (state) => state.category === doomed.category
    );
    if (sameCategory.length === 1) {
      throw badRequest(
        `A team needs at least one ${doomed.category} state, so this one can't be deleted`
      );
    }
    const now = new Date();
    const moving = await tx
      .update(issue)
      .set({
        stateId: target.id,
        ...(target.category === doomed.category
          ? {}
          : lifecycleSql(target.category, now)),
      })
      .where(eq(issue.stateId, doomed.id))
      .returning({ id: issue.id });
    if (moving.length > 0) {
      await tx.insert(issueEvent).values(
        moving.map((row) => ({
          workspaceId: input.workspaceId,
          issueId: row.id,
          actorId: input.actorId,
          type: "state_changed",
          // The name too: the state is gone, so its id won't resolve.
          data: { from: doomed.id, to: target.id, fromName: doomed.name },
        }))
      );
    }
    await tx.delete(workflowState).where(eq(workflowState.id, doomed.id));
    await writeOrder(
      tx,
      states.filter((state) => state.id !== doomed.id)
    );
    return {
      teamId: doomed.teamId,
      name: doomed.name,
      movedTo: target.name,
      movedIssueIds: moving.map((row) => row.id),
    };
  });
}
