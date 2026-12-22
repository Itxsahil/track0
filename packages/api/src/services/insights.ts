import { user } from "@track0/db/schema/auth";
import {
  cycle,
  issue,
  issueEvent,
  workflowState,
} from "@track0/db/schema/tracker";
import { and, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";

import { teamFilter } from "../access";
import { notFound } from "./errors";
import type { Executor } from "./workspaces";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/** Monday 00:00 UTC of the week holding this date (Postgres' week). */
export function weekStart(date: Date): Date {
  const day = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  );
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - sinceMonday * DAY_MS);
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** The value at a fraction of the way through sorted numbers, or null. */
export function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * fraction;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  const low = sorted[below] ?? 0;
  const high = sorted[above] ?? low;
  return low + (high - low) * (position - below);
}

const days = (ms: number) => Math.round((ms / DAY_MS) * 10) / 10;

interface IssueTimes {
  assigneeId: string | null;
  completedAt: Date | null;
  createdAt: Date;
  startedAt: Date | null;
}

/**
 * Days from start to done. Issues moved straight to done get their start
 * set at that moment, so for those the time runs from creation instead.
 */
function cycleDays(row: IssueTimes): number | null {
  if (!row.completedAt) {
    return null;
  }
  const started =
    row.startedAt && row.startedAt.getTime() < row.completedAt.getTime()
      ? row.startedAt
      : row.createdAt;
  return days(row.completedAt.getTime() - started.getTime());
}

export interface OverviewInput {
  now?: Date;
  teamId?: string;
  /** The caller's visible teams; undefined for every team. */
  teamIds?: string[];
  weeks: number;
  workspaceId: string;
}

/**
 * Throughput and cycle time per week, the same figures for the period
 * before (for the change), work in progress now, and a per-person table.
 * Weeks start on Monday, in UTC. Canceled issues don't count as done.
 */
export async function insightsOverview(db: Executor, input: OverviewInput) {
  const now = input.now ?? new Date();
  const thisWeek = weekStart(now);
  const rangeStart = new Date(thisWeek.getTime() - (input.weeks - 1) * WEEK_MS);
  const previousStart = new Date(rangeStart.getTime() - input.weeks * WEEK_MS);
  const scope = and(
    eq(issue.workspaceId, input.workspaceId),
    teamFilter(issue.teamId, input.teamIds),
    input.teamId ? eq(issue.teamId, input.teamId) : undefined
  );

  const [rows, [inProgress]] = await Promise.all([
    db
      .select({
        createdAt: issue.createdAt,
        startedAt: issue.startedAt,
        completedAt: issue.completedAt,
        assigneeId: issue.assigneeId,
      })
      .from(issue)
      .where(
        and(
          scope,
          or(
            gte(issue.createdAt, previousStart),
            gte(issue.completedAt, previousStart)
          )
        )
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(issue)
      .innerJoin(workflowState, eq(workflowState.id, issue.stateId))
      .where(
        and(
          scope,
          eq(workflowState.category, "started"),
          isNull(issue.archivedAt)
        )
      ),
  ]);

  const inRange = (date: Date | null, from: Date, to: Date) =>
    date !== null && date >= from && date < to;
  const rangeEnd = new Date(thisWeek.getTime() + WEEK_MS);

  const weeks = Array.from({ length: input.weeks }, (_, index) => {
    const start = new Date(rangeStart.getTime() + index * WEEK_MS);
    const end = new Date(start.getTime() + WEEK_MS);
    const done = rows.filter((row) => inRange(row.completedAt, start, end));
    const times = done
      .map(cycleDays)
      .filter((value): value is number => value !== null);
    return {
      start: isoDay(start),
      completed: done.length,
      created: rows.filter((row) => inRange(row.createdAt, start, end)).length,
      medianCycleDays: percentile(times, 0.5),
    };
  });

  const doneIn = (from: Date, to: Date) =>
    rows.filter((row) => inRange(row.completedAt, from, to));
  const current = doneIn(rangeStart, rangeEnd);
  const previous = doneIn(previousStart, rangeStart);
  const timesOf = (list: IssueTimes[]) =>
    list.map(cycleDays).filter((value): value is number => value !== null);

  // Per person, among issues finished in the range.
  const byPerson = new Map<string | null, number[]>();
  for (const row of current) {
    const list = byPerson.get(row.assigneeId) ?? [];
    const time = cycleDays(row);
    if (time !== null) {
      list.push(time);
    }
    byPerson.set(row.assigneeId, list);
  }
  const ids = [...byPerson.keys()].filter((id): id is string => id !== null);
  const names = ids.length
    ? await db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(inArray(user.id, ids))
    : [];
  const nameOf = new Map(names.map((row) => [row.id, row.name]));
  const people = [...byPerson.entries()]
    .map(([id, times]) => ({
      userId: id,
      name: id ? (nameOf.get(id) ?? "Someone") : "Unassigned",
      completed: current.filter((row) => row.assigneeId === id).length,
      medianCycleDays: percentile(times, 0.5),
    }))
    .sort((a, b) => b.completed - a.completed || a.name.localeCompare(b.name));

  return {
    weeks,
    totals: {
      completed: current.length,
      previousCompleted: previous.length,
      created: rows.filter((row) =>
        inRange(row.createdAt, rangeStart, rangeEnd)
      ).length,
      medianCycleDays: percentile(timesOf(current), 0.5),
      previousMedianCycleDays: percentile(timesOf(previous), 0.5),
      inProgress: inProgress?.count ?? 0,
    },
    people,
  };
}

/**
 * A cycle's scope and the issues still open in it, at its start and then
 * at each midnight (UTC) until its end, rebuilt from the history: an issue
 * counts from when it joined the cycle until it left (rolled over or moved
 * out), and stops being open once completed or canceled. Points after now
 * are null.
 */
export async function cycleBurndown(
  db: Executor,
  input: { cycleId: string; now?: Date; workspaceId: string }
) {
  const now = input.now ?? new Date();
  const [current] = await db
    .select({
      id: cycle.id,
      teamId: cycle.teamId,
      startsAt: cycle.startsAt,
      endsAt: cycle.endsAt,
    })
    .from(cycle)
    .where(
      and(eq(cycle.id, input.cycleId), eq(cycle.workspaceId, input.workspaceId))
    )
    .limit(1);
  if (!current) {
    throw notFound("Cycle");
  }
  const events = await db
    .select({
      issueId: issueEvent.issueId,
      createdAt: issueEvent.createdAt,
      from: sql<string | null>`${issueEvent.data} ->> 'from'`,
      to: sql<string | null>`${issueEvent.data} ->> 'to'`,
    })
    .from(issueEvent)
    .where(
      and(
        eq(issueEvent.workspaceId, input.workspaceId),
        eq(issueEvent.type, "cycle_changed"),
        or(
          sql`${issueEvent.data} ->> 'from' = ${current.id}`,
          sql`${issueEvent.data} ->> 'to' = ${current.id}`
        )
      )
    )
    .orderBy(issueEvent.createdAt);
  const issueIds = [...new Set(events.map((event) => event.issueId))];
  const issues = await db
    .select({
      id: issue.id,
      cycleId: issue.cycleId,
      createdAt: issue.createdAt,
      completedAt: issue.completedAt,
      canceledAt: issue.canceledAt,
    })
    .from(issue)
    .where(
      and(
        eq(issue.workspaceId, input.workspaceId),
        issueIds.length > 0
          ? or(eq(issue.cycleId, current.id), inArray(issue.id, issueIds))
          : eq(issue.cycleId, current.id)
      )
    );

  // Each issue's stretches in the cycle, as [joined, left) times.
  const stretches = issues.map((row) => {
    const own = events.filter((event) => event.issueId === row.id);
    const [first] = own;
    let inCycle = first
      ? first.from === current.id
      : row.cycleId === current.id;
    let joined = inCycle ? row.createdAt.getTime() : 0;
    const spans: [number, number][] = [];
    for (const event of own) {
      if (event.to === current.id && !inCycle) {
        inCycle = true;
        joined = event.createdAt.getTime();
      } else if (event.from === current.id && inCycle) {
        inCycle = false;
        spans.push([joined, event.createdAt.getTime()]);
      }
    }
    if (inCycle) {
      spans.push([joined, Number.POSITIVE_INFINITY]);
    }
    const done = row.completedAt ?? row.canceledAt;
    return { spans, doneAt: done ? done.getTime() : null };
  });

  const firstDay = Date.UTC(
    current.startsAt.getUTCFullYear(),
    current.startsAt.getUTCMonth(),
    current.startsAt.getUTCDate()
  );
  const dayCount = Math.max(
    1,
    Math.ceil((current.endsAt.getTime() - firstDay) / DAY_MS)
  );
  const counts = Array.from({ length: dayCount + 1 }, (_, index) => {
    const at = Math.min(firstDay + index * DAY_MS, current.endsAt.getTime());
    const moment = index === 0 ? current.startsAt.getTime() : at;
    if (moment > now.getTime()) {
      return {
        date: isoDay(new Date(firstDay + index * DAY_MS)),
        scope: null,
        remaining: null,
      };
    }
    const members = stretches.filter((item) =>
      item.spans.some(([from, to]) => from <= moment && moment < to)
    );
    const remaining = members.filter(
      (item) => item.doneAt === null || item.doneAt > moment
    ).length;
    return {
      date: isoDay(new Date(firstDay + index * DAY_MS)),
      scope: members.length,
      remaining,
    };
  });
  const startScope = counts[0]?.scope ?? 0;
  return {
    cycleId: current.id,
    teamId: current.teamId,
    days: counts.map((point, index) => ({
      ...point,
      // A straight line from the starting scope to zero at the end.
      ideal: Math.round(startScope * (1 - index / dayCount) * 10) / 10,
    })),
  };
}
