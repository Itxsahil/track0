import type { Database } from "@track0/db";
import {
  issue,
  issueEvent,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import type { SQL } from "drizzle-orm";
import { and, asc, eq, min, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";

import { badRequest, notFound } from "./errors";
import type { Executor } from "./workspaces";
import { isMember } from "./workspaces";

type StateCategory = (typeof workflowState.$inferSelect)["category"];
type IssueRow = typeof issue.$inferSelect;

const IDENTIFIER_PATTERN = /^(?<key>[A-Z][A-Z0-9]{1,6})-(?<number>\d+)$/u;
const DEFAULT_LIST_LIMIT = 250;

/** Columns returned for an issue, with its ENG-142 style identifier. */
const issueFields = {
  id: issue.id,
  identifier: sql<string>`${team.key} || '-' || ${issue.number}`,
  number: issue.number,
  title: issue.title,
  description: issue.description,
  priority: issue.priority,
  teamId: issue.teamId,
  stateId: issue.stateId,
  stateName: workflowState.name,
  stateCategory: workflowState.category,
  assigneeId: issue.assigneeId,
  creatorId: issue.creatorId,
  parentId: issue.parentId,
  sortOrder: issue.sortOrder,
  estimate: issue.estimate,
  dueDate: issue.dueDate,
  startedAt: issue.startedAt,
  completedAt: issue.completedAt,
  canceledAt: issue.canceledAt,
  createdAt: issue.createdAt,
  updatedAt: issue.updatedAt,
};

function selectIssues(db: Executor) {
  return db
    .select(issueFields)
    .from(issue)
    .innerJoin(team, eq(team.id, issue.teamId))
    .innerJoin(workflowState, eq(workflowState.id, issue.stateId));
}

/** Lifecycle timestamps for an issue that moves into a state category. */
function lifecycleFor(
  category: StateCategory,
  current: Pick<IssueRow, "startedAt">,
  now: Date
): Pick<IssueRow, "startedAt" | "completedAt" | "canceledAt"> {
  switch (category) {
    case "backlog":
    case "unstarted":
      return { startedAt: null, completedAt: null, canceledAt: null };
    case "started":
      return {
        startedAt: current.startedAt ?? now,
        completedAt: null,
        canceledAt: null,
      };
    case "completed":
      return {
        startedAt: current.startedAt ?? now,
        completedAt: now,
        canceledAt: null,
      };
    case "canceled":
      return {
        startedAt: current.startedAt,
        completedAt: null,
        canceledAt: now,
      };
    default:
      throw new Error(`Unknown state category: ${category satisfies never}`);
  }
}

/** A sort key that places an issue at the top of its state's column. */
async function topOfColumnKey(
  tx: Executor,
  teamId: string,
  stateId: string
): Promise<string> {
  const [row] = await tx
    .select({ first: min(issue.sortOrder) })
    .from(issue)
    .where(and(eq(issue.teamId, teamId), eq(issue.stateId, stateId)));
  return generateKeyBetween(null, row?.first ?? null);
}

async function findTeamState(
  tx: Executor,
  teamId: string,
  stateId: string | undefined
) {
  const states = await tx
    .select()
    .from(workflowState)
    .where(eq(workflowState.teamId, teamId))
    .orderBy(asc(workflowState.position));
  if (stateId) {
    const state = states.find((candidate) => candidate.id === stateId);
    if (!state) {
      throw badRequest("That state doesn't belong to this issue's team");
    }
    return state;
  }
  // New issues start in the team's first backlog state.
  const state =
    states.find((candidate) => candidate.category === "backlog") ?? states[0];
  if (!state) {
    throw new Error(`Team ${teamId} has no workflow states`);
  }
  return state;
}

async function assertAssignable(
  tx: Executor,
  workspaceId: string,
  assigneeId: string | null | undefined
) {
  if (assigneeId && !(await isMember(tx, workspaceId, assigneeId))) {
    throw badRequest("The assignee isn't a member of this workspace");
  }
}

async function assertParentInWorkspace(
  tx: Executor,
  workspaceId: string,
  parentId: string | null | undefined
) {
  if (!parentId) {
    return;
  }
  const [parent] = await tx
    .select({ id: issue.id })
    .from(issue)
    .where(and(eq(issue.id, parentId), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  if (!parent) {
    throw notFound("Parent issue");
  }
}

async function getIssueById(db: Executor, workspaceId: string, id: string) {
  const [row] = await selectIssues(db)
    .where(and(eq(issue.id, id), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Issue");
  }
  return row;
}

export interface CreateIssueInput {
  actorId: string;
  assigneeId?: string | null;
  description?: string | null;
  parentId?: string | null;
  priority?: number;
  stateId?: string;
  teamId: string;
  title: string;
  workspaceId: string;
}

export function createIssue(db: Database, input: CreateIssueInput) {
  return db.transaction(async (tx) => {
    // Takes a row lock on the team until commit, so concurrent creates in
    // the same team get consecutive numbers instead of the same one.
    const [counter] = await tx
      .update(team)
      .set({ issueSeq: sql`${team.issueSeq} + 1` })
      .where(
        and(eq(team.id, input.teamId), eq(team.workspaceId, input.workspaceId))
      )
      .returning({ number: team.issueSeq });
    if (!counter) {
      throw notFound("Team");
    }

    const state = await findTeamState(tx, input.teamId, input.stateId);
    await assertAssignable(tx, input.workspaceId, input.assigneeId);
    await assertParentInWorkspace(tx, input.workspaceId, input.parentId);

    const [created] = await tx
      .insert(issue)
      .values({
        workspaceId: input.workspaceId,
        teamId: input.teamId,
        number: counter.number,
        title: input.title,
        description: input.description ?? null,
        stateId: state.id,
        priority: input.priority ?? 0,
        assigneeId: input.assigneeId ?? null,
        creatorId: input.actorId,
        parentId: input.parentId ?? null,
        sortOrder: await topOfColumnKey(tx, input.teamId, state.id),
        ...lifecycleFor(state.category, { startedAt: null }, new Date()),
      })
      .returning({ id: issue.id });
    if (!created) {
      throw new Error("Issue insert returned no row");
    }

    await tx.insert(issueEvent).values({
      workspaceId: input.workspaceId,
      issueId: created.id,
      actorId: input.actorId,
      type: "created",
    });

    return getIssueById(tx, input.workspaceId, created.id);
  });
}

export interface ListIssuesInput {
  assigneeId?: string;
  limit?: number;
  stateId?: string;
  teamId?: string;
  workspaceId: string;
}

export function listIssues(db: Database, input: ListIssuesInput) {
  const filters: SQL[] = [eq(issue.workspaceId, input.workspaceId)];
  if (input.teamId) {
    filters.push(eq(issue.teamId, input.teamId));
  }
  if (input.stateId) {
    filters.push(eq(issue.stateId, input.stateId));
  }
  if (input.assigneeId) {
    filters.push(eq(issue.assigneeId, input.assigneeId));
  }
  return selectIssues(db)
    .where(and(...filters))
    .orderBy(asc(issue.sortOrder))
    .limit(input.limit ?? DEFAULT_LIST_LIMIT);
}

/** Looks up an issue by its identifier, such as ENG-142. */
export async function getIssueByIdentifier(
  db: Database,
  workspaceId: string,
  identifier: string
) {
  const match = IDENTIFIER_PATTERN.exec(identifier.toUpperCase());
  if (!match?.groups) {
    throw badRequest(`"${identifier}" isn't an issue identifier like ENG-142`);
  }
  const { key = "", number = "" } = match.groups;
  const [row] = await selectIssues(db)
    .where(
      and(
        eq(issue.workspaceId, workspaceId),
        eq(team.key, key),
        eq(issue.number, Number(number))
      )
    )
    .limit(1);
  if (!row) {
    throw notFound(`Issue ${identifier}`);
  }
  return row;
}

export interface UpdateIssueInput {
  actorId: string;
  assigneeId?: string | null;
  description?: string | null;
  issueId: string;
  priority?: number;
  stateId?: string;
  title?: string;
  workspaceId: string;
}

type IssueChanges = Partial<typeof issue.$inferInsert>;
type EventInsert = typeof issueEvent.$inferInsert;

export function updateIssue(db: Database, input: UpdateIssueInput) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(issue)
      .where(
        and(
          eq(issue.id, input.issueId),
          eq(issue.workspaceId, input.workspaceId)
        )
      )
      .for("update");
    if (!current) {
      throw notFound("Issue");
    }

    const changes: IssueChanges = {};
    const events: EventInsert[] = [];
    const record = (type: string, from: unknown, to: unknown) => {
      events.push({
        workspaceId: input.workspaceId,
        issueId: current.id,
        actorId: input.actorId,
        type,
        data: { from, to },
      });
    };

    if (input.title !== undefined && input.title !== current.title) {
      changes.title = input.title;
      record("title_changed", current.title, input.title);
    }
    if (
      input.description !== undefined &&
      input.description !== current.description
    ) {
      changes.description = input.description;
      // Descriptions can be long, so the event only notes that it changed.
      record("description_changed", null, null);
    }
    if (input.priority !== undefined && input.priority !== current.priority) {
      changes.priority = input.priority;
      record("priority_changed", current.priority, input.priority);
    }
    if (
      input.assigneeId !== undefined &&
      input.assigneeId !== current.assigneeId
    ) {
      await assertAssignable(tx, input.workspaceId, input.assigneeId);
      changes.assigneeId = input.assigneeId;
      record("assignee_changed", current.assigneeId, input.assigneeId);
    }
    if (input.stateId !== undefined && input.stateId !== current.stateId) {
      const state = await findTeamState(tx, current.teamId, input.stateId);
      Object.assign(changes, lifecycleFor(state.category, current, new Date()));
      changes.stateId = state.id;
      changes.sortOrder = await topOfColumnKey(tx, current.teamId, state.id);
      record("state_changed", current.stateId, state.id);
    }

    if (events.length > 0) {
      await tx.update(issue).set(changes).where(eq(issue.id, current.id));
      await tx.insert(issueEvent).values(events);
    }

    return getIssueById(tx, input.workspaceId, current.id);
  });
}
