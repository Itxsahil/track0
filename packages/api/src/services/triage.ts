import type { Database } from "@track0/db";
import type { SlaHours } from "@track0/db/schema/tracker";
import {
  issue,
  issueEvent,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
} from "drizzle-orm";

import { createComment } from "./comments";
import { badRequest, notFound } from "./errors";
import {
  getIssueById,
  LEAVE_TRIAGE,
  selectIssues,
  updateIssue,
} from "./issues";
import { applySlaPolicy } from "./sla";
import type { Executor } from "./workspaces";

const OPEN_CATEGORIES = ["completed", "canceled"] as const;

/** An issue waiting in triage that hasn't been closed some other way. */
const waiting = and(
  eq(issue.inTriage, true),
  isNull(issue.archivedAt),
  notInArray(workflowState.category, [...OPEN_CATEGORIES])
);

/**
 * A team's triage queue, oldest first. Snoozed issues come last, and only
 * when asked for.
 */
export function listTriage(
  db: Executor,
  input: {
    includeSnoozed?: boolean;
    now?: Date;
    teamId: string;
    workspaceId: string;
  }
) {
  const now = input.now ?? new Date();
  return selectIssues(db)
    .where(
      and(
        eq(issue.workspaceId, input.workspaceId),
        eq(issue.teamId, input.teamId),
        waiting,
        input.includeSnoozed
          ? undefined
          : or(isNull(issue.snoozedUntil), sql`${issue.snoozedUntil} <= ${now}`)
      )
    )
    .orderBy(
      sql`${issue.snoozedUntil} > ${now} nulls first`,
      asc(issue.createdAt),
      asc(issue.id)
    )
    .limit(500);
}

/** How many issues wait in each team's queue (snoozed ones left out). */
export async function triageCounts(
  db: Executor,
  input: { teamIds?: string[]; workspaceId: string }
) {
  const rows = await db
    .select({ teamId: issue.teamId, count: sql<number>`count(*)::int` })
    .from(issue)
    .innerJoin(workflowState, eq(workflowState.id, issue.stateId))
    .where(
      and(
        eq(issue.workspaceId, input.workspaceId),
        input.teamIds ? inArray(issue.teamId, input.teamIds) : undefined,
        waiting,
        or(isNull(issue.snoozedUntil), sql`${issue.snoozedUntil} <= now()`)
      )
    )
    .groupBy(issue.teamId);
  const counts: Record<string, number> = Object.fromEntries(
    rows.map((row) => [row.teamId, row.count])
  );
  return counts;
}

async function triageIssue(db: Executor, workspaceId: string, issueId: string) {
  const [row] = await db
    .select({
      id: issue.id,
      teamId: issue.teamId,
      inTriage: issue.inTriage,
    })
    .from(issue)
    .where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Issue");
  }
  if (!row.inTriage) {
    throw badRequest("That issue isn't waiting in triage");
  }
  return row;
}

export interface AcceptInput {
  actorId: string;
  assigneeId?: string | null;
  issueId: string;
  priority?: number;
  /** Where it goes; it stays in its current (backlog) state if left out. */
  stateId?: string;
  workspaceId: string;
}

/** Takes an issue out of triage, optionally setting its state and owner. */
export async function acceptTriage(db: Database, input: AcceptInput) {
  const row = await triageIssue(db, input.workspaceId, input.issueId);
  await updateIssue(db, {
    workspaceId: input.workspaceId,
    issueId: row.id,
    actorId: input.actorId,
    stateId: input.stateId,
    priority: input.priority,
    assigneeId: input.assigneeId,
  });
  await db.transaction(async (tx) => {
    await tx.update(issue).set(LEAVE_TRIAGE).where(eq(issue.id, row.id));
    await tx.insert(issueEvent).values({
      workspaceId: input.workspaceId,
      issueId: row.id,
      actorId: input.actorId,
      type: "triage_accepted",
      data: {},
    });
  });
  return getIssueById(db, input.workspaceId, row.id);
}

/**
 * Declines an issue: moves it to the team's first canceled state, with
 * the reason as a comment so the person who filed it can see why.
 */
export async function declineTriage(
  db: Database,
  input: {
    actorId: string;
    issueId: string;
    reason?: string;
    workspaceId: string;
  }
) {
  const row = await triageIssue(db, input.workspaceId, input.issueId);
  const [canceled] = await db
    .select({ id: workflowState.id })
    .from(workflowState)
    .where(
      and(
        eq(workflowState.teamId, row.teamId),
        eq(workflowState.category, "canceled")
      )
    )
    .orderBy(asc(workflowState.position))
    .limit(1);
  if (!canceled) {
    throw badRequest("This team has no canceled state to decline into");
  }
  const reason = input.reason?.trim();
  if (reason) {
    await createComment(db, {
      workspaceId: input.workspaceId,
      issueId: row.id,
      authorId: input.actorId,
      body: `Declined in triage: ${reason}`,
    });
  }
  await updateIssue(db, {
    workspaceId: input.workspaceId,
    issueId: row.id,
    actorId: input.actorId,
    stateId: canceled.id,
  });
  await db.insert(issueEvent).values({
    workspaceId: input.workspaceId,
    issueId: row.id,
    actorId: input.actorId,
    type: "triage_declined",
    data: reason ? { reason } : {},
  });
  return getIssueById(db, input.workspaceId, row.id);
}

/** Hides an issue from the queue until a time, or brings it back (null). */
export async function snoozeTriage(
  db: Database,
  input: {
    actorId: string;
    issueId: string;
    until: Date | null;
    workspaceId: string;
  }
) {
  const row = await triageIssue(db, input.workspaceId, input.issueId);
  if (input.until && input.until.getTime() <= Date.now()) {
    throw badRequest("Snooze until a time in the future");
  }
  await db.transaction(async (tx) => {
    await tx
      .update(issue)
      .set({ snoozedUntil: input.until })
      .where(eq(issue.id, row.id));
    await tx.insert(issueEvent).values({
      workspaceId: input.workspaceId,
      issueId: row.id,
      actorId: input.actorId,
      type: input.until ? "triage_snoozed" : "triage_unsnoozed",
      data: input.until ? { until: input.until.toISOString() } : {},
    });
  });
  return getIssueById(db, input.workspaceId, row.id);
}

export interface TeamProcessInput {
  slaHours?: SlaHours;
  teamId: string;
  triageEnabled?: boolean;
  workspaceId: string;
}

/**
 * Turns triage on or off and sets the SLA policy. Turning triage off lets
 * every waiting issue through to its backlog state; a new SLA policy
 * moves the deadlines of the team's open issues.
 */
export function updateTeamProcess(db: Database, input: TeamProcessInput) {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({
        id: team.id,
        triageEnabled: team.triageEnabled,
        slaHours: team.slaHours,
      })
      .from(team)
      .where(
        and(eq(team.id, input.teamId), eq(team.workspaceId, input.workspaceId))
      )
      .for("update");
    if (!current) {
      throw notFound("Team");
    }
    const changes: { slaHours?: SlaHours; triageEnabled?: boolean } = {};
    if (
      input.triageEnabled !== undefined &&
      input.triageEnabled !== current.triageEnabled
    ) {
      changes.triageEnabled = input.triageEnabled;
      if (!input.triageEnabled) {
        await tx
          .update(issue)
          .set(LEAVE_TRIAGE)
          .where(and(eq(issue.teamId, current.id), eq(issue.inTriage, true)));
      }
    }
    if (
      input.slaHours !== undefined &&
      JSON.stringify(input.slaHours) !== JSON.stringify(current.slaHours)
    ) {
      changes.slaHours = input.slaHours;
      await applySlaPolicy(tx, current.id, input.slaHours);
    }
    if (Object.keys(changes).length > 0) {
      await tx.update(team).set(changes).where(eq(team.id, current.id));
    }
    return {
      triageEnabled: changes.triageEnabled ?? current.triageEnabled,
      slaHours: changes.slaHours ?? current.slaHours,
      changed: Object.keys(changes),
    };
  });
}

/** Issues in triage that a snooze no longer hides; for tests. */
export const snoozeOver = (now: Date) =>
  or(isNull(issue.snoozedUntil), gt(sql`${now}`, issue.snoozedUntil));
