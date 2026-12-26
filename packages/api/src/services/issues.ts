import type { Database } from "@track0/db";
import { user } from "@track0/db/schema/auth";
import type { SlaHours } from "@track0/db/schema/tracker";
import {
  issue,
  issueEvent,
  issueFieldValue,
  issueLabel,
  issueRelation,
  label,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { and, asc, eq, inArray, isNull, min, ne, or, sql } from "drizzle-orm";
import { generateKeyBetween } from "fractional-indexing";
import { teamFilter } from "../access";
import type { CompiledQuery } from "../tql";
import { assertCycleForTeam } from "./cycles";
import { badRequest, notFound } from "./errors";
import { assertMilestoneInProject, assertProjectForTeam } from "./projects";
import { slaFieldsFor, slaStatusSql } from "./sla";
import type { Executor } from "./workspaces";
import { isMember } from "./workspaces";

type StateCategory = (typeof workflowState.$inferSelect)["category"];
type IssueRow = typeof issue.$inferSelect;

const IDENTIFIER_PATTERN = /^(?<key>[A-Z][A-Z0-9]{1,6})-(?<number>\d+)$/u;
const DEFAULT_LIST_LIMIT = 250;

/** Columns returned for an issue, with its ENG-142 style identifier. */
export const issueFields = {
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
  cycleId: issue.cycleId,
  projectId: issue.projectId,
  milestoneId: issue.milestoneId,
  sortOrder: issue.sortOrder,
  estimate: issue.estimate,
  dueDate: issue.dueDate,
  startedAt: issue.startedAt,
  completedAt: issue.completedAt,
  canceledAt: issue.canceledAt,
  archivedAt: issue.archivedAt,
  inTriage: issue.inTriage,
  snoozedUntil: issue.snoozedUntil,
  slaStartedAt: issue.slaStartedAt,
  slaDueAt: issue.slaDueAt,
  slaStatus: slaStatusSql(),
  createdAt: issue.createdAt,
  updatedAt: issue.updatedAt,
  labelIds: sql<string[]>`coalesce((
    select array_agg(${issueLabel.labelId}::text order by ${issueLabel.labelId})
    from ${issueLabel} where ${issueLabel.issueId} = ${issue.id}
  ), '{}')`,
  subIssueCount: sql<number>`(
    select count(*)::int from ${issue} as child
    where child.parent_id = ${issue.id} and child.archived_at is null
  )`,
  subIssueDoneCount: sql<number>`(
    select count(*)::int from ${issue} as child
    where child.parent_id = ${issue.id} and child.archived_at is null
      and child.completed_at is not null
  )`,
  /** Unfinished issues that block this one. */
  blockedByCount: sql<number>`(
    select count(*)::int from ${issueRelation}
    join ${issue} as blocker on blocker.id = ${issueRelation.issueId}
    where ${issueRelation.relatedIssueId} = ${issue.id}
      and ${issueRelation.type} = 'blocks'
      and blocker.archived_at is null
      and blocker.completed_at is null and blocker.canceled_at is null
  )`,
};

export function selectIssues(db: Executor) {
  return db
    .select(issueFields)
    .from(issue)
    .innerJoin(team, eq(team.id, issue.teamId))
    .innerJoin(workflowState, eq(workflowState.id, issue.stateId));
}

/** Taking an issue out of the triage queue. */
export const LEAVE_TRIAGE = { inTriage: false, snoozedUntil: null } as const;

const isOpen = (row: Pick<IssueRow, "completedAt" | "canceledAt">) =>
  row.completedAt === null && row.canceledAt === null;

/** Lifecycle timestamps for an issue that moves into a state category. */
export function lifecycleFor(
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
export async function topOfColumnKey(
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

export async function getIssueById(
  db: Executor,
  workspaceId: string,
  id: string
) {
  const [row] = await selectIssues(db)
    .where(and(eq(issue.id, id), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Issue");
  }
  return row;
}

/**
 * Checks that parentId can be this issue's parent: same workspace, and not
 * the issue itself or one of its own sub-issues (which would make a loop).
 */
async function assertValidParent(
  tx: Executor,
  workspaceId: string,
  issueId: string,
  parentId: string | null
) {
  if (!parentId) {
    return;
  }
  await assertParentInWorkspace(tx, workspaceId, parentId);
  const result = await tx.execute<{ found: boolean }>(sql`
    with recursive ancestors(id, parent_id) as (
      select ${issue.id}, ${issue.parentId} from ${issue} where ${issue.id} = ${parentId}
      union
      select i.id, i.parent_id from ${issue} i
      join ancestors a on i.id = a.parent_id
    )
    select exists (select 1 from ancestors where id = ${issueId}) as found
  `);
  if (result.rows[0]?.found) {
    throw badRequest(
      "An issue can't be a sub-issue of itself or its own sub-issues"
    );
  }
}

async function issueTeamId(
  tx: Executor,
  workspaceId: string,
  issueId: string
): Promise<string> {
  const [row] = await tx
    .select({ teamId: issue.teamId })
    .from(issue)
    .where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Issue");
  }
  return row.teamId;
}

/** Locks the issue row for the rest of the transaction and returns it. */
async function lockIssue(tx: Executor, workspaceId: string, issueId: string) {
  const [current] = await tx
    .select()
    .from(issue)
    .where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)))
    .for("update");
  if (!current) {
    throw notFound("Issue");
  }
  return current;
}

/**
 * Where a new issue starts: in triage when the team uses it and no state
 * was chosen (or a guest or agent filed it), and with an SLA deadline when
 * the team has one for its priority. Closed issues get neither.
 */
function intakeFor(
  owner: { slaHours: SlaHours; triageEnabled: boolean },
  category: StateCategory,
  input: Pick<CreateIssueInput, "alwaysTriage" | "priority" | "stateId">,
  now: Date
) {
  if (category === "completed" || category === "canceled") {
    return { inTriage: false, sla: {} };
  }
  return {
    inTriage:
      owner.triageEnabled &&
      (input.alwaysTriage === true || input.stateId === undefined),
    sla: slaFieldsFor(
      owner.slaHours,
      input.priority ?? 0,
      { slaStartedAt: null },
      now
    ),
  };
}

export interface CreateIssueInput {
  actorId: string;
  /**
   * Send it to triage even if a state was chosen, when the team uses
   * triage (for guests and agents).
   */
  alwaysTriage?: boolean;
  assigneeId?: string | null;
  cycleId?: string | null;
  description?: string | null;
  milestoneId?: string | null;
  parentId?: string | null;
  priority?: number;
  projectId?: string | null;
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
      .returning({
        number: team.issueSeq,
        triageEnabled: team.triageEnabled,
        slaHours: team.slaHours,
      });
    if (!counter) {
      throw notFound("Team");
    }

    const state = await findTeamState(tx, input.teamId, input.stateId);
    await assertCycleForTeam(
      tx,
      input.workspaceId,
      input.teamId,
      input.cycleId
    );
    await assertAssignable(tx, input.workspaceId, input.assigneeId);
    await assertParentInWorkspace(tx, input.workspaceId, input.parentId);
    await assertProjectPlacement(tx, input.workspaceId, input.teamId, {
      projectId: input.projectId ?? null,
      milestoneId: input.milestoneId ?? null,
    });

    const now = new Date();
    const { inTriage, sla } = intakeFor(counter, state.category, input, now);

    const [created] = await tx
      .insert(issue)
      .values({
        workspaceId: input.workspaceId,
        teamId: input.teamId,
        number: counter.number,
        inTriage,
        ...sla,
        title: input.title,
        description: input.description ?? null,
        stateId: state.id,
        priority: input.priority ?? 0,
        assigneeId: input.assigneeId ?? null,
        creatorId: input.actorId,
        parentId: input.parentId ?? null,
        cycleId: input.cycleId ?? null,
        projectId: input.projectId ?? null,
        milestoneId: input.milestoneId ?? null,
        sortOrder: await topOfColumnKey(tx, input.teamId, state.id),
        ...lifecycleFor(state.category, { startedAt: null }, now),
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
      // Lets notifications tell the first assignee without another lookup.
      data: input.assigneeId ? { assigneeId: input.assigneeId } : {},
    });

    return getIssueById(tx, input.workspaceId, created.id);
  });
}

export interface ListIssuesInput {
  /** A user id, or null for unassigned issues. */
  assigneeId?: string | null;
  /** A compiled TQL query (see tql/), applied on top of the other filters. */
  compiled?: CompiledQuery;
  /** A cycle id, or null for issues in no cycle. */
  cycleId?: string | null;
  /** Leave out issues waiting in triage (team views do). */
  excludeTriage?: boolean;
  includeArchived?: boolean;
  labelId?: string;
  limit?: number;
  milestoneId?: string;
  parentId?: string;
  priority?: number;
  /** A project id, or null for issues in no project. */
  projectId?: string | null;
  stateId?: string;
  teamId?: string;
  /** Only these teams' issues (the caller's visible teams). */
  teamIds?: string[];
  workspaceId: string;
}

/** column = value; null means "is null"; undefined means no filter. */
function matching(
  column: SQLWrapper,
  value: string | number | null | undefined
): SQL | undefined {
  if (value === undefined) {
    return;
  }
  return value === null ? isNull(column) : eq(column, value);
}

export function listIssues(db: Database, input: ListIssuesInput) {
  const { compiled } = input;
  const filters = [
    eq(issue.workspaceId, input.workspaceId),
    compiled?.where,
    teamFilter(issue.teamId, input.teamIds),
    matching(issue.teamId, input.teamId),
    matching(issue.stateId, input.stateId),
    matching(issue.assigneeId, input.assigneeId),
    matching(issue.priority, input.priority),
    matching(issue.cycleId, input.cycleId),
    matching(issue.projectId, input.projectId),
    matching(issue.milestoneId, input.milestoneId),
    matching(issue.parentId, input.parentId),
    input.labelId
      ? sql`exists (select 1 from ${issueLabel} where ${issueLabel.issueId} = ${issue.id} and ${issueLabel.labelId} = ${input.labelId})`
      : undefined,
  ];
  if (!(input.includeArchived || compiled?.includeArchived)) {
    filters.push(isNull(issue.archivedAt));
  }
  if (input.excludeTriage) {
    filters.push(eq(issue.inTriage, false));
  }
  return (
    selectIssues(db)
      .where(and(...filters))
      // A query's sort: comes first; the board order breaks ties, and the
      // id breaks ties if two moves ever produce the same sort key.
      .orderBy(
        ...(compiled?.orderBy ?? []),
        asc(issue.sortOrder),
        asc(issue.id)
      )
      .limit(input.limit ?? DEFAULT_LIST_LIMIT)
  );
}

/** Custom field values, for the issue page to show with everything else. */
const issueDetailFields = {
  ...issueFields,
  fieldValues: sql<{ fieldId: string; value: string | number | boolean }[]>`(
    select coalesce(
      jsonb_agg(jsonb_build_object(
        'fieldId', ${issueFieldValue.fieldId}, 'value', ${issueFieldValue.value}
      )),
      '[]'::jsonb
    )
    from ${issueFieldValue} where ${issueFieldValue.issueId} = ${issue.id}
  )`,
};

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
  const [row] = await db
    .select(issueDetailFields)
    .from(issue)
    .innerJoin(team, eq(team.id, issue.teamId))
    .innerJoin(workflowState, eq(workflowState.id, issue.stateId))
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
  /** Null when track0 itself acts (an automation, say). */
  actorId: string | null;
  assigneeId?: string | null;
  /** A cycle of the issue's team, or null to take it out of its cycle. */
  cycleId?: string | null;
  description?: string | null;
  /** YYYY-MM-DD, or null to clear. */
  dueDate?: string | null;
  /** Added to the data of every event this records, such as which automation. */
  eventData?: Record<string, unknown>;
  issueId: string;
  /** A milestone of the issue's (new) project, or null. */
  milestoneId?: string | null;
  parentId?: string | null;
  priority?: number;
  /** A project the issue's team is part of, or null. */
  projectId?: string | null;
  stateId?: string;
  title?: string;
  workspaceId: string;
}

type IssueChanges = Partial<typeof issue.$inferInsert>;
type EventInsert = typeof issueEvent.$inferInsert;
type RecordChange = (type: string, from: unknown, to: unknown) => void;

/** Fields copied as given, with the event a change to each one logs. */
const PLAIN_FIELDS = [
  ["title", "title_changed"],
  ["priority", "priority_changed"],
  ["dueDate", "due_date_changed"],
] as const;

/** Changes to fields that need no checks against other rows. */
function diffPlainFields(
  input: UpdateIssueInput,
  current: IssueRow,
  changes: IssueChanges,
  record: RecordChange
) {
  for (const [field, eventType] of PLAIN_FIELDS) {
    const next = input[field];
    if (next !== undefined && next !== current[field]) {
      Object.assign(changes, { [field]: next });
      record(eventType, current[field], next);
    }
  }
  if (
    input.description !== undefined &&
    input.description !== current.description
  ) {
    changes.description = input.description;
    // Descriptions can be long, so the event only notes that it changed.
    record("description_changed", null, null);
  }
}

/** Checks a project and milestone pair for an issue of `teamId`. */
async function assertProjectPlacement(
  tx: Executor,
  workspaceId: string,
  teamId: string,
  next: { projectId: string | null; milestoneId: string | null }
) {
  if (next.projectId) {
    await assertProjectForTeam(tx, workspaceId, teamId, next.projectId);
  }
  if (next.milestoneId) {
    await assertMilestoneInProject(
      tx,
      workspaceId,
      next.projectId,
      next.milestoneId
    );
  }
}

function nextMilestoneId(
  input: UpdateIssueInput,
  current: IssueRow,
  projectChanged: boolean
): string | null {
  if (input.milestoneId !== undefined) {
    return input.milestoneId;
  }
  return projectChanged ? null : current.milestoneId;
}

/**
 * Project and milestone changes. Moving to another project drops the
 * milestone unless a new one (of that project) is given.
 */
async function diffProjectFields(
  tx: Executor,
  input: UpdateIssueInput,
  current: IssueRow,
  changes: IssueChanges,
  record: RecordChange
) {
  const projectId =
    input.projectId === undefined ? current.projectId : input.projectId;
  const projectChanged = projectId !== current.projectId;
  const milestoneId = nextMilestoneId(input, current, projectChanged);
  const milestoneChanged = milestoneId !== current.milestoneId;
  if (!(projectChanged || milestoneChanged)) {
    return;
  }
  if (projectChanged && projectId) {
    await assertProjectForTeam(
      tx,
      input.workspaceId,
      current.teamId,
      projectId
    );
  }
  if (milestoneChanged && milestoneId) {
    await assertMilestoneInProject(
      tx,
      input.workspaceId,
      projectId,
      milestoneId
    );
  }
  if (projectChanged) {
    changes.projectId = projectId;
    record("project_changed", current.projectId, projectId);
  }
  if (milestoneChanged) {
    changes.milestoneId = milestoneId;
    record("milestone_changed", current.milestoneId, milestoneId);
  }
}

export function updateIssue(db: Executor, input: UpdateIssueInput) {
  return db.transaction(async (tx) => {
    if (input.cycleId) {
      // Check (and share-lock) the cycle before locking the issue, the same
      // order rollover takes them in, so the two can't deadlock. An issue
      // never changes team, so reading it unlocked here is safe.
      const teamId = await issueTeamId(tx, input.workspaceId, input.issueId);
      await assertCycleForTeam(tx, input.workspaceId, teamId, input.cycleId);
    }
    const current = await lockIssue(tx, input.workspaceId, input.issueId);

    const changes: IssueChanges = {};
    const events: EventInsert[] = [];
    const record: RecordChange = (type, from, to) => {
      events.push({
        workspaceId: input.workspaceId,
        issueId: current.id,
        actorId: input.actorId,
        type,
        data: { from, to, ...input.eventData },
      });
    };

    diffPlainFields(input, current, changes, record);
    if (
      input.assigneeId !== undefined &&
      input.assigneeId !== current.assigneeId
    ) {
      await assertAssignable(tx, input.workspaceId, input.assigneeId);
      changes.assigneeId = input.assigneeId;
      record("assignee_changed", current.assigneeId, input.assigneeId);
    }
    if (input.parentId !== undefined && input.parentId !== current.parentId) {
      await assertValidParent(
        tx,
        input.workspaceId,
        current.id,
        input.parentId
      );
      changes.parentId = input.parentId;
      record("parent_changed", current.parentId, input.parentId);
    }
    await diffProjectFields(tx, input, current, changes, record);
    if (input.cycleId !== undefined && input.cycleId !== current.cycleId) {
      changes.cycleId = input.cycleId;
      record("cycle_changed", current.cycleId, input.cycleId);
    }
    if (input.stateId !== undefined && input.stateId !== current.stateId) {
      const state = await findTeamState(tx, current.teamId, input.stateId);
      Object.assign(changes, lifecycleFor(state.category, current, new Date()));
      changes.stateId = state.id;
      changes.sortOrder = await topOfColumnKey(tx, current.teamId, state.id);
      // Moving an issue anywhere is a triage decision.
      Object.assign(changes, LEAVE_TRIAGE);
      record("state_changed", current.stateId, state.id);
    }
    if (changes.priority !== undefined && isOpen(current)) {
      const [owner] = await tx
        .select({ slaHours: team.slaHours })
        .from(team)
        .where(eq(team.id, current.teamId));
      Object.assign(
        changes,
        slaFieldsFor(
          owner?.slaHours ?? {},
          changes.priority,
          current,
          new Date()
        )
      );
    }

    if (events.length > 0) {
      await tx.update(issue).set(changes).where(eq(issue.id, current.id));
      await tx.insert(issueEvent).values(events);
    }

    return getIssueById(tx, input.workspaceId, current.id);
  });
}

export interface MoveIssueInput {
  actorId: string;
  issueId: string;
  /** The issue that will sit directly below it, if any. */
  nextId?: string | null;
  /** The issue that will sit directly above it, if any. */
  previousId?: string | null;
  /** The column it's dropped into; defaults to its current state. */
  stateId?: string;
  workspaceId: string;
}

/**
 * Drag and drop: places an issue between two neighbours, optionally in a
 * new state. Only the moved issue's sort key changes.
 */
export function moveIssue(db: Executor, input: MoveIssueInput) {
  return db.transaction(async (tx) => {
    const current = await lockIssue(tx, input.workspaceId, input.issueId);
    const targetStateId = input.stateId ?? current.stateId;
    const state = await findTeamState(tx, current.teamId, targetStateId);

    const neighbourIds = [input.previousId, input.nextId].filter(
      (id): id is string => Boolean(id)
    );
    const neighbours =
      neighbourIds.length > 0
        ? await tx
            .select({ id: issue.id, sortOrder: issue.sortOrder })
            .from(issue)
            .where(
              and(
                inArray(issue.id, neighbourIds),
                eq(issue.teamId, current.teamId),
                eq(issue.stateId, state.id)
              )
            )
        : [];
    const keyOf = (id: string | null | undefined) => {
      if (!id) {
        return null;
      }
      const neighbour = neighbours.find((candidate) => candidate.id === id);
      if (!neighbour) {
        throw badRequest("Neighbouring issues must be in the same column");
      }
      return neighbour.sortOrder;
    };
    const before = keyOf(input.previousId);
    const after = keyOf(input.nextId);
    // Two concurrent moves can leave neighbours with equal keys; then just
    // go below the previous one rather than fail.
    const sortOrder =
      before !== null && after !== null && before >= after
        ? generateKeyBetween(before, null)
        : generateKeyBetween(before, after);

    const changes: IssueChanges = { sortOrder };
    if (state.id !== current.stateId) {
      Object.assign(changes, lifecycleFor(state.category, current, new Date()));
      Object.assign(changes, LEAVE_TRIAGE);
      changes.stateId = state.id;
      await tx.insert(issueEvent).values({
        workspaceId: input.workspaceId,
        issueId: current.id,
        actorId: input.actorId,
        type: "state_changed",
        data: { from: current.stateId, to: state.id },
      });
    }
    await tx.update(issue).set(changes).where(eq(issue.id, current.id));
    return getIssueById(tx, input.workspaceId, current.id);
  });
}

export interface ArchiveIssueInput {
  /** Null when track0 itself acts (an automation, say). */
  actorId: string | null;
  archived: boolean;
  /** Added to the data of every event this records, such as which automation. */
  eventData?: Record<string, unknown>;
  issueId: string;
  workspaceId: string;
}

export function setIssueArchived(db: Executor, input: ArchiveIssueInput) {
  return db.transaction(async (tx) => {
    const current = await lockIssue(tx, input.workspaceId, input.issueId);
    if (Boolean(current.archivedAt) !== input.archived) {
      await tx
        .update(issue)
        .set({ archivedAt: input.archived ? new Date() : null })
        .where(eq(issue.id, current.id));
      await tx.insert(issueEvent).values({
        workspaceId: input.workspaceId,
        issueId: current.id,
        actorId: input.actorId,
        type: input.archived ? "archived" : "unarchived",
        data: { ...input.eventData },
      });
    }
    return getIssueById(tx, input.workspaceId, current.id);
  });
}

export interface SetIssueLabelsInput {
  /** Null when track0 itself acts (an automation, say). */
  actorId: string | null;
  /** Added to the data of every event this records, such as which automation. */
  eventData?: Record<string, unknown>;
  issueId: string;
  labelIds: string[];
  workspaceId: string;
}

/** Replaces an issue's labels and logs which were added and removed. */
export function setIssueLabels(db: Executor, input: SetIssueLabelsInput) {
  return db.transaction(async (tx) => {
    const current = await lockIssue(tx, input.workspaceId, input.issueId);
    const wanted = [...new Set(input.labelIds)];

    if (wanted.length > 0) {
      // Workspace labels, or labels of this issue's own team.
      const allowed = await tx
        .select({ id: label.id })
        .from(label)
        .where(
          and(
            inArray(label.id, wanted),
            eq(label.workspaceId, input.workspaceId),
            or(isNull(label.teamId), eq(label.teamId, current.teamId))
          )
        );
      if (allowed.length !== wanted.length) {
        throw badRequest("Some labels don't belong to this issue's team");
      }
    }

    const existing = await tx
      .select({ labelId: issueLabel.labelId })
      .from(issueLabel)
      .where(eq(issueLabel.issueId, current.id));
    const had = new Set(existing.map((row) => row.labelId));
    const added = wanted.filter((id) => !had.has(id));
    const removed = [...had].filter((id) => !wanted.includes(id));

    if (removed.length > 0) {
      await tx
        .delete(issueLabel)
        .where(
          and(
            eq(issueLabel.issueId, current.id),
            inArray(issueLabel.labelId, removed)
          )
        );
    }
    if (added.length > 0) {
      await tx
        .insert(issueLabel)
        .values(added.map((labelId) => ({ issueId: current.id, labelId })));
    }
    if (added.length > 0 || removed.length > 0) {
      await tx.insert(issueEvent).values({
        workspaceId: input.workspaceId,
        issueId: current.id,
        actorId: input.actorId,
        type: "labels_changed",
        data: { added, removed, ...input.eventData },
      });
      // Labels live in another table, so bump updatedAt by hand.
      await tx
        .update(issue)
        .set({ updatedAt: new Date() })
        .where(eq(issue.id, current.id));
    }
    return getIssueById(tx, input.workspaceId, current.id);
  });
}

/** An issue's history, oldest first, with who made each change. */
export async function listIssueActivity(
  db: Database,
  workspaceId: string,
  issueId: string
) {
  await getIssueById(db, workspaceId, issueId);
  return db
    .select({
      id: issueEvent.id,
      type: issueEvent.type,
      data: issueEvent.data,
      createdAt: issueEvent.createdAt,
      actor: {
        id: user.id,
        name: user.name,
        image: user.image,
      },
    })
    .from(issueEvent)
    .leftJoin(user, eq(user.id, issueEvent.actorId))
    .where(
      and(
        eq(issueEvent.workspaceId, workspaceId),
        eq(issueEvent.issueId, issueId),
        // Comments are listed on their own; this event only feeds notifications.
        ne(issueEvent.type, "commented")
      )
    )
    .orderBy(asc(issueEvent.createdAt), asc(issueEvent.id));
}
