import type { Database } from "@track0/db";
import {
  cycle,
  issue,
  issueEvent,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import type { SQL } from "drizzle-orm";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  sql,
} from "drizzle-orm";

import { addDaysInZone, nextMidnightInZone } from "../time-zone";
import { badRequest, notFound } from "./errors";
import type { Executor } from "./workspaces";

type CycleRow = typeof cycle.$inferSelect;
type TeamRow = typeof team.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** Unfinished means anything not in a completed or canceled state. */
const FINISHED_CATEGORIES = ["completed", "canceled"] as const;

/** Where a cycle stands relative to now. */
export type CycleStatus = "upcoming" | "current" | "ended" | "completed";

export function cycleStatus(
  row: Pick<CycleRow, "startsAt" | "endsAt" | "completedAt">,
  now: Date
): CycleStatus {
  if (row.completedAt) {
    return "completed";
  }
  if (row.endsAt <= now) {
    return "ended";
  }
  return row.startsAt <= now ? "current" : "upcoming";
}

/** Columns returned for a cycle, with issue counts for its progress bar. */
const cycleFields = {
  id: cycle.id,
  teamId: cycle.teamId,
  number: cycle.number,
  name: cycle.name,
  startsAt: cycle.startsAt,
  endsAt: cycle.endsAt,
  completedAt: cycle.completedAt,
  rolledOverCount: cycle.rolledOverCount,
  createdAt: cycle.createdAt,
  issueCount: sql<number>`(
    select count(*)::int from ${issue}
    where ${issue.cycleId} = ${cycle.id} and ${issue.archivedAt} is null
  )`,
  startedCount: sql<number>`(
    select count(*)::int from ${issue}
    join ${workflowState} on ${workflowState.id} = ${issue.stateId}
    where ${issue.cycleId} = ${cycle.id} and ${issue.archivedAt} is null
      and ${workflowState.category} = 'started'
  )`,
  completedCount: sql<number>`(
    select count(*)::int from ${issue}
    join ${workflowState} on ${workflowState.id} = ${issue.stateId}
    where ${issue.cycleId} = ${cycle.id} and ${issue.archivedAt} is null
      and ${workflowState.category} = 'completed'
  )`,
};

function withStatus<
  T extends Pick<CycleRow, "startsAt" | "endsAt" | "completedAt">,
>(row: T, now: Date) {
  return { ...row, status: cycleStatus(row, now) };
}

/** A team's cycles, oldest first, with their status and progress. */
export async function listCycles(
  db: Executor,
  workspaceId: string,
  teamId: string,
  now = new Date()
) {
  const rows = await db
    .select(cycleFields)
    .from(cycle)
    .where(and(eq(cycle.workspaceId, workspaceId), eq(cycle.teamId, teamId)))
    .orderBy(asc(cycle.startsAt));
  return rows.map((row) => withStatus(row, now));
}

export async function getCycle(
  db: Executor,
  workspaceId: string,
  cycleId: string,
  now = new Date()
) {
  const [row] = await db
    .select(cycleFields)
    .from(cycle)
    .where(and(eq(cycle.id, cycleId), eq(cycle.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Cycle");
  }
  return withStatus(row, now);
}

/** Locks the team row, which serializes every change to its cycles. */
async function lockTeam(tx: Executor, workspaceId: string, teamId: string) {
  const [row] = await tx
    .select()
    .from(team)
    .where(and(eq(team.id, teamId), eq(team.workspaceId, workspaceId)))
    .for("update");
  if (!row) {
    throw notFound("Team");
  }
  return row;
}

async function findOverlap(
  tx: Executor,
  teamId: string,
  startsAt: Date,
  endsAt: Date,
  exceptId?: string
) {
  const filters: SQL[] = [
    eq(cycle.teamId, teamId),
    lt(cycle.startsAt, endsAt),
    gt(cycle.endsAt, startsAt),
  ];
  if (exceptId) {
    filters.push(ne(cycle.id, exceptId));
  }
  const [clash] = await tx
    .select({ number: cycle.number })
    .from(cycle)
    .where(and(...filters))
    .limit(1);
  return clash;
}

async function assertNoOverlap(
  tx: Executor,
  teamId: string,
  startsAt: Date,
  endsAt: Date,
  exceptId?: string
) {
  const clash = await findOverlap(tx, teamId, startsAt, endsAt, exceptId);
  if (clash) {
    throw badRequest(`Those dates overlap Cycle ${clash.number}`);
  }
}

/**
 * A new cycle starts in the future, as in Linear: tomorrow at the earliest
 * from the app, which picks whole days. Then every boundary is a midnight,
 * so a day-based form can't suggest dates that clash with the last cycle.
 */
function assertStartsLater(startsAt: Date, now: Date) {
  if (startsAt <= now) {
    throw badRequest("A cycle can start tomorrow at the earliest");
  }
}

function assertOrder(startsAt: Date, endsAt: Date) {
  if (endsAt <= startsAt) {
    throw badRequest("A cycle has to end after it starts");
  }
}

async function insertCycle(
  tx: Executor,
  current: TeamRow,
  values: { name?: string | null; startsAt: Date; endsAt: Date }
) {
  const [counter] = await tx
    .update(team)
    .set({ cycleSeq: sql`${team.cycleSeq} + 1` })
    .where(eq(team.id, current.id))
    .returning({ number: team.cycleSeq });
  if (!counter) {
    throw notFound("Team");
  }
  const [created] = await tx
    .insert(cycle)
    .values({
      workspaceId: current.workspaceId,
      teamId: current.id,
      number: counter.number,
      name: values.name ?? null,
      startsAt: values.startsAt,
      endsAt: values.endsAt,
    })
    .returning({ id: cycle.id });
  if (!created) {
    throw new Error("Cycle insert returned no row");
  }
  return created;
}

/**
 * Where the next planned cycle starts: right after the last one, skipping
 * whole cycle lengths that have already passed so cycles stay on the same
 * weekday and hour. A given first start wins when nothing is planned.
 */
function nextPlannedStart(
  latestEnd: Date | undefined,
  firstStartsAt: Date | undefined,
  weeks: number,
  now: Date,
  timeZone: string
): Date {
  if (firstStartsAt) {
    return firstStartsAt;
  }
  if (!latestEnd) {
    // Tomorrow at midnight in the team's time zone.
    return nextMidnightInZone(now, timeZone);
  }
  if (latestEnd > now) {
    return latestEnd;
  }
  // Cycles missed while the server was down, counted in whole cycles.
  const skipped = Math.floor(
    (now.getTime() - latestEnd.getTime()) / (weeks * WEEK_MS)
  );
  return addDaysInZone(latestEnd, skipped * weeks * 7, timeZone);
}

/**
 * Plans cycles back to back so the team always has a current cycle and
 * upcomingCycleCount after it. The caller must hold the team's row lock.
 * Returns the ids of the cycles it created.
 */
export async function ensureUpcomingCycles(
  tx: Executor,
  current: TeamRow,
  now: Date,
  firstStartsAt?: Date
): Promise<string[]> {
  if (!current.cyclesEnabled) {
    return [];
  }
  const ahead = await tx
    .select({ endsAt: cycle.endsAt })
    .from(cycle)
    .where(
      and(
        eq(cycle.teamId, current.id),
        isNull(cycle.completedAt),
        gt(cycle.endsAt, now)
      )
    );
  const wanted = current.upcomingCycleCount + 1;
  if (ahead.length >= wanted) {
    return [];
  }
  const [latest] = await tx
    .select({ endsAt: cycle.endsAt })
    .from(cycle)
    .where(eq(cycle.teamId, current.id))
    .orderBy(desc(cycle.endsAt))
    .limit(1);
  const weeks = current.cycleDurationWeeks;
  let startsAt = nextPlannedStart(
    latest?.endsAt,
    ahead.length > 0 ? undefined : firstStartsAt,
    weeks,
    now,
    current.timeZone
  );
  const ranges: { startsAt: Date; endsAt: Date }[] = [];
  for (let count = ahead.length; count < wanted; count += 1) {
    // Whole weeks on the team's clock: midnight stays midnight across
    // daylight saving.
    const endsAt = addDaysInZone(startsAt, weeks * 7, current.timeZone);
    ranges.push({ startsAt, endsAt });
    startsAt = endsAt;
  }
  return await insertPlannedCycles(tx, current, ranges);
}

/**
 * Inserts back-to-back cycles, stopping before the first one that would
 * overlap a cycle someone made by hand (rather than failing).
 */
async function insertPlannedCycles(
  tx: Executor,
  current: TeamRow,
  ranges: { startsAt: Date; endsAt: Date }[]
): Promise<string[]> {
  const [first] = ranges;
  const last = ranges.at(-1);
  if (!(first && last)) {
    return [];
  }
  const [clash] = await tx
    .select({ startsAt: cycle.startsAt })
    .from(cycle)
    .where(
      and(
        eq(cycle.teamId, current.id),
        lt(cycle.startsAt, last.endsAt),
        gt(cycle.endsAt, first.startsAt)
      )
    )
    .orderBy(asc(cycle.startsAt))
    .limit(1);
  const fitting = clash
    ? ranges.filter((range) => range.endsAt <= clash.startsAt)
    : ranges;
  if (fitting.length === 0) {
    return [];
  }
  const [counter] = await tx
    .update(team)
    .set({ cycleSeq: sql`${team.cycleSeq} + ${fitting.length}` })
    .where(eq(team.id, current.id))
    .returning({ last: team.cycleSeq });
  if (!counter) {
    throw notFound("Team");
  }
  const firstNumber = counter.last - fitting.length + 1;
  const rows = await tx
    .insert(cycle)
    .values(
      fitting.map((range, index) => ({
        workspaceId: current.workspaceId,
        teamId: current.id,
        number: firstNumber + index,
        startsAt: range.startsAt,
        endsAt: range.endsAt,
      }))
    )
    .returning({ id: cycle.id, number: cycle.number });
  return rows.sort((a, b) => a.number - b.number).map((row) => row.id);
}

export interface CreateCycleInput {
  endsAt: Date;
  name?: string | null;
  startsAt: Date;
  teamId: string;
  workspaceId: string;
}

export async function createCycle(
  db: Database,
  input: CreateCycleInput,
  now = new Date()
) {
  assertOrder(input.startsAt, input.endsAt);
  assertStartsLater(input.startsAt, now);
  return await db.transaction(async (tx) => {
    const current = await lockTeam(tx, input.workspaceId, input.teamId);
    await assertNoOverlap(tx, current.id, input.startsAt, input.endsAt);
    const created = await insertCycle(tx, current, input);
    return getCycle(tx, input.workspaceId, created.id);
  });
}

/** Locks a cycle row; take the team lock first. */
async function lockCycle(tx: Executor, workspaceId: string, cycleId: string) {
  const [row] = await tx
    .select()
    .from(cycle)
    .where(and(eq(cycle.id, cycleId), eq(cycle.workspaceId, workspaceId)))
    .for("update");
  if (!row) {
    throw notFound("Cycle");
  }
  return row;
}

async function findCycleTeam(
  db: Executor,
  workspaceId: string,
  cycleId: string
) {
  const [row] = await db
    .select({ teamId: cycle.teamId })
    .from(cycle)
    .where(and(eq(cycle.id, cycleId), eq(cycle.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Cycle");
  }
  return row.teamId;
}

export interface UpdateCycleInput {
  cycleId: string;
  endsAt?: Date;
  name?: string | null;
  startsAt?: Date;
  workspaceId: string;
}

export async function updateCycle(
  db: Database,
  input: UpdateCycleInput,
  now = new Date()
) {
  const teamId = await findCycleTeam(db, input.workspaceId, input.cycleId);
  return db.transaction(async (tx) => {
    await lockTeam(tx, input.workspaceId, teamId);
    const current = await lockCycle(tx, input.workspaceId, input.cycleId);
    const datesChanged =
      input.startsAt !== undefined || input.endsAt !== undefined;
    if (datesChanged && current.completedAt) {
      throw badRequest("A completed cycle's dates can't change");
    }
    const startsAt = input.startsAt ?? current.startsAt;
    const endsAt = input.endsAt ?? current.endsAt;
    if (datesChanged) {
      assertOrder(startsAt, endsAt);
      // Moving a cycle's start is planning it again, so the same rule holds.
      if (startsAt.getTime() !== current.startsAt.getTime()) {
        assertStartsLater(startsAt, now);
      }
      await assertNoOverlap(tx, current.teamId, startsAt, endsAt, current.id);
    }
    await tx
      .update(cycle)
      .set({
        startsAt,
        endsAt,
        name: input.name === undefined ? current.name : input.name,
      })
      .where(eq(cycle.id, current.id));
    return getCycle(tx, input.workspaceId, current.id);
  });
}

/**
 * Deletes a cycle that hasn't been completed. Its issues leave the cycle,
 * and each one logs that in its history.
 */
export async function deleteCycle(
  db: Database,
  input: { actorId: string; cycleId: string; workspaceId: string }
) {
  const teamId = await findCycleTeam(db, input.workspaceId, input.cycleId);
  return db.transaction(async (tx) => {
    await lockTeam(tx, input.workspaceId, teamId);
    const current = await lockCycle(tx, input.workspaceId, input.cycleId);
    if (current.completedAt) {
      throw badRequest(
        "A completed cycle is part of the team's history and can't be deleted"
      );
    }
    const moved = await tx
      .update(issue)
      .set({ cycleId: null })
      .where(eq(issue.cycleId, current.id))
      .returning({ id: issue.id });
    if (moved.length > 0) {
      await tx.insert(issueEvent).values(
        moved.map((row) => ({
          workspaceId: input.workspaceId,
          issueId: row.id,
          actorId: input.actorId,
          type: "cycle_changed",
          data: { from: current.id, to: null },
        }))
      );
    }
    await tx.delete(cycle).where(eq(cycle.id, current.id));
    return { id: current.id, issueIds: moved.map((row) => row.id) };
  });
}

export interface CycleSettingsInput {
  cycleDurationWeeks?: number;
  cyclesEnabled?: boolean;
  /**
   * When turning cycles on: when the first cycle starts, in the future.
   * Without it, the first cycle starts at the next midnight in the team's
   * time zone.
   */
  firstCycleStartsAt?: Date;
  teamId: string;
  /** The team's IANA time zone, which cycles start and end by. */
  timeZone?: string;
  upcomingCycleCount?: number;
  workspaceId: string;
}

/** Turns cycles on or off for a team and plans cycles ahead when on. */
export function updateCycleSettings(
  db: Database,
  input: CycleSettingsInput,
  now = new Date()
) {
  return db.transaction(async (tx) => {
    if (input.firstCycleStartsAt) {
      assertStartsLater(input.firstCycleStartsAt, now);
    }
    const current = await lockTeam(tx, input.workspaceId, input.teamId);
    const [updated] = await tx
      .update(team)
      .set({
        cyclesEnabled: input.cyclesEnabled ?? current.cyclesEnabled,
        cycleDurationWeeks:
          input.cycleDurationWeeks ?? current.cycleDurationWeeks,
        upcomingCycleCount:
          input.upcomingCycleCount ?? current.upcomingCycleCount,
        timeZone: input.timeZone ?? current.timeZone,
      })
      .where(eq(team.id, current.id))
      .returning();
    if (!updated) {
      throw notFound("Team");
    }
    const created = await ensureUpcomingCycles(
      tx,
      updated,
      now,
      input.firstCycleStartsAt
    );
    return { team: updated, createdCycleIds: created };
  });
}

/**
 * Checks that an issue can be put in this cycle: same team, not closed.
 * Takes a share lock on the cycle so a rollover can't close it before the
 * caller commits. Lock the cycle before the issue, as rollover does.
 */
export async function assertCycleForTeam(
  tx: Executor,
  workspaceId: string,
  teamId: string,
  cycleId: string | null | undefined
) {
  if (!cycleId) {
    return;
  }
  const [row] = await tx
    .select({
      teamId: cycle.teamId,
      completedAt: cycle.completedAt,
    })
    .from(cycle)
    .where(and(eq(cycle.id, cycleId), eq(cycle.workspaceId, workspaceId)))
    .for("share");
  if (!row) {
    throw notFound("Cycle");
  }
  if (row.teamId !== teamId) {
    throw badRequest("That cycle belongs to another team");
  }
  if (row.completedAt) {
    throw badRequest("That cycle is already completed");
  }
}

export interface RolloverResult {
  /** Cycles that were closed or planned. */
  cycleIds: string[];
  /** Issues that moved to the next cycle (or out of cycles). */
  issueIds: string[];
  workspaceId: string;
}

/** Closes one ended cycle and moves its unfinished issues on. */
async function rolloverCycle(
  db: Database,
  due: Pick<CycleRow, "id" | "teamId" | "workspaceId">,
  now: Date
): Promise<RolloverResult | null> {
  return await db.transaction(async (tx) => {
    const current = await lockTeam(tx, due.workspaceId, due.teamId);
    const [closing] = await tx
      .select()
      .from(cycle)
      .where(
        and(
          eq(cycle.id, due.id),
          isNull(cycle.completedAt),
          lte(cycle.endsAt, now)
        )
      )
      .for("update");
    if (!closing) {
      // Another server closed it, or its dates moved.
      return null;
    }
    const planned = await ensureUpcomingCycles(tx, current, now);
    const [next] = await tx
      .select({ id: cycle.id })
      .from(cycle)
      .where(
        and(
          eq(cycle.teamId, current.id),
          isNull(cycle.completedAt),
          gt(cycle.endsAt, now),
          ne(cycle.id, closing.id)
        )
      )
      .orderBy(asc(cycle.startsAt))
      .limit(1);
    const nextId = next?.id ?? null;

    const unfinished = await tx
      .select({ id: issue.id })
      .from(issue)
      .innerJoin(workflowState, eq(workflowState.id, issue.stateId))
      .where(
        and(
          eq(issue.cycleId, closing.id),
          isNull(issue.archivedAt),
          notInArray(workflowState.category, [...FINISHED_CATEGORIES])
        )
      );
    const issueIds = unfinished.map((row) => row.id);
    if (issueIds.length > 0) {
      await tx
        .update(issue)
        .set({ cycleId: nextId })
        .where(inArray(issue.id, issueIds));
      await tx.insert(issueEvent).values(
        issueIds.map((issueId) => ({
          workspaceId: closing.workspaceId,
          issueId,
          actorId: null,
          type: "cycle_changed",
          data: { from: closing.id, to: nextId, rollover: true },
        }))
      );
    }
    await tx
      .update(cycle)
      .set({ completedAt: now, rolledOverCount: issueIds.length })
      .where(eq(cycle.id, closing.id));

    return {
      workspaceId: closing.workspaceId,
      cycleIds: [closing.id, ...planned],
      issueIds,
    };
  });
}

/**
 * Closes every cycle that has ended: unfinished issues move to the team's
 * next cycle (planned on the spot if cycles are on), and the cycle is
 * marked completed. Safe to run from several servers at once.
 */
export async function rolloverDueCycles(
  db: Database,
  now = new Date()
): Promise<RolloverResult[]> {
  const due = await db
    .select({
      id: cycle.id,
      teamId: cycle.teamId,
      workspaceId: cycle.workspaceId,
    })
    .from(cycle)
    .where(and(isNull(cycle.completedAt), lte(cycle.endsAt, now)))
    .orderBy(asc(cycle.endsAt));
  // Each cycle closes in its own transaction. Two cycles of one team wait
  // for each other on the team's row lock; different teams run side by side.
  const results = await Promise.all(
    due.map((row) => rolloverCycle(db, row, now))
  );
  return results.filter((result): result is RolloverResult => result !== null);
}

/**
 * Plans cycles for teams that have them on but are running short, such as
 * after the upcoming count was raised. Cheap enough to run each tick.
 */
export async function planCyclesForAllTeams(
  db: Database,
  now = new Date()
): Promise<RolloverResult[]> {
  const teams = await db
    .select({ id: team.id, workspaceId: team.workspaceId })
    .from(team)
    .where(
      and(
        eq(team.cyclesEnabled, true),
        sql`(
          select count(*) from ${cycle}
          where ${cycle.teamId} = ${team.id} and ${cycle.completedAt} is null
            and ${cycle.endsAt} > ${now}
        ) < ${team.upcomingCycleCount} + 1`
      )
    );
  const results = await Promise.all(
    teams.map(async (row) => ({
      workspaceId: row.workspaceId,
      cycleIds: await db.transaction(async (tx) => {
        const current = await lockTeam(tx, row.workspaceId, row.id);
        return ensureUpcomingCycles(tx, current, now);
      }),
      issueIds: [],
    }))
  );
  return results.filter((result) => result.cycleIds.length > 0);
}
