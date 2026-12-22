import type { SlaHours } from "@track0/db/schema/tracker";
import { issue, issueEvent, workflowState } from "@track0/db/schema/tracker";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import type { Executor } from "./workspaces";

/*
 * SLAs: each team sets how many hours an issue of each priority has to be
 * finished. The clock starts when the issue gets a deadline (creation, or
 * the first priority that has one) and is counted in clock hours, not
 * working hours. Changing an issue's priority moves its deadline but keeps
 * when the clock started.
 */

const HOUR_MS = 60 * 60 * 1000;
/** Warn once this share of the time is used. */
export const SLA_WARN_FRACTION = 0.75;

export const SLA_STATUSES = [
  "none",
  "on_track",
  "at_risk",
  "breached",
  "met",
  "missed",
] as const;
export type SlaStatus = (typeof SLA_STATUSES)[number];

const PRIORITY_KEYS = ["1", "2", "3", "4"] as const;

/** The hours a priority gets, or null for none. Priority 0 never has one. */
export function slaHoursFor(policy: SlaHours, priority: number): number | null {
  const key = PRIORITY_KEYS[priority - 1];
  if (!key) {
    return null;
  }
  const hours = policy[key];
  return typeof hours === "number" && hours > 0 ? hours : null;
}

export interface SlaFields {
  slaBreachedAt: Date | null;
  slaDueAt: Date | null;
  slaStartedAt: Date | null;
  slaWarnedAt: Date | null;
}

/**
 * The SLA columns for an issue now at this priority. Keeps the clock's
 * start; clears the warning and breach marks when the new deadline is
 * still ahead, so the job can raise them again.
 */
export function slaFieldsFor(
  policy: SlaHours,
  priority: number,
  current: Pick<SlaFields, "slaStartedAt"> & Partial<SlaFields>,
  now: Date
): SlaFields {
  const hours = slaHoursFor(policy, priority);
  if (hours === null) {
    return {
      slaStartedAt: null,
      slaDueAt: null,
      slaWarnedAt: null,
      slaBreachedAt: null,
    };
  }
  const startedAt = current.slaStartedAt ?? now;
  const dueAt = new Date(startedAt.getTime() + hours * HOUR_MS);
  const ahead = dueAt.getTime() > now.getTime();
  return {
    slaStartedAt: startedAt,
    slaDueAt: dueAt,
    slaWarnedAt: ahead ? null : (current.slaWarnedAt ?? null),
    slaBreachedAt: ahead ? null : (current.slaBreachedAt ?? null),
  };
}

export interface SlaInput {
  canceledAt: Date | null;
  completedAt: Date | null;
  slaDueAt: Date | null;
  slaStartedAt: Date | null;
}

/** Where an issue stands against its deadline. */
export function slaStatus(row: SlaInput, now: Date): SlaStatus {
  if (!row.slaDueAt || row.canceledAt) {
    return "none";
  }
  const due = row.slaDueAt.getTime();
  if (row.completedAt) {
    return row.completedAt.getTime() <= due ? "met" : "missed";
  }
  if (now.getTime() >= due) {
    return "breached";
  }
  const start = (row.slaStartedAt ?? row.slaDueAt).getTime();
  const warnAt = start + (due - start) * SLA_WARN_FRACTION;
  return now.getTime() >= warnAt ? "at_risk" : "on_track";
}

/** The same as slaStatus, in SQL, for queries (sla:breached). */
export function slaStatusSql(at?: Date): SQL<SlaStatus> {
  const now = at ? sql`${at.toISOString()}::timestamptz` : sql`now()`;
  return sql<SlaStatus>`case
    when ${issue.slaDueAt} is null or ${issue.canceledAt} is not null then 'none'
    when ${issue.completedAt} is not null then
      case when ${issue.completedAt} <= ${issue.slaDueAt} then 'met' else 'missed' end
    when ${now} >= ${issue.slaDueAt} then 'breached'
    when ${now} >= ${issue.slaStartedAt} + (${issue.slaDueAt} - ${issue.slaStartedAt}) * ${SLA_WARN_FRACTION}::float then 'at_risk'
    else 'on_track'
  end`;
}

/**
 * Recomputes the deadlines of a team's open issues after its SLA policy
 * changed. Issues that had no deadline start their clock now.
 */
export async function applySlaPolicy(
  db: Executor,
  teamId: string,
  policy: SlaHours,
  now = new Date()
) {
  const hours = (priority: number) => slaHoursFor(policy, priority);
  const cases = [1, 2, 3, 4]
    .map((priority) => {
      const value = hours(priority);
      return value === null
        ? sql`when ${priority} then null`
        : sql`when ${priority} then ${value}::float`;
    })
    .reduce((all, part) => sql`${all} ${part}`);
  const hoursSql = sql`(case ${issue.priority} ${cases} else null end)`;
  const start = sql`coalesce(${issue.slaStartedAt}, ${now})`;
  const due = sql`${start} + ${hoursSql} * interval '1 hour'`;
  await db.execute(sql`
    update ${issue} set
      sla_started_at = case when ${hoursSql} is null then null else ${start} end,
      sla_due_at = case when ${hoursSql} is null then null else ${due} end,
      sla_warned_at = case when ${hoursSql} is null or ${due} > ${now} then null else ${issue.slaWarnedAt} end,
      sla_breached_at = case when ${hoursSql} is null or ${due} > ${now} then null else ${issue.slaBreachedAt} end
    where ${issue.teamId} = ${teamId}
      and ${issue.completedAt} is null
      and ${issue.canceledAt} is null
      and ${issue.archivedAt} is null
  `);
}

/** An open issue: not done, canceled or archived. */
const openIssue = sql`${issue.completedAt} is null and ${issue.canceledAt} is null and ${issue.archivedAt} is null
  and exists (select 1 from ${workflowState} where ${workflowState.id} = ${issue.stateId}
    and ${workflowState.category} not in ('completed', 'canceled'))`;

interface FlaggedRow {
  id: string;
  workspaceId: string;
}

/**
 * Marks deadlines that are close or have passed, once each, and records an
 * issue event for each (sla_at_risk, sla_breached), which becomes inbox
 * notifications and webhook deliveries like any other change. Each update
 * re-checks its condition under the row lock, so several servers running
 * this at once can't mark an issue twice.
 */
export async function flagSlaDeadlines(db: Executor, now = new Date()) {
  const breached = await db.execute<FlaggedRow>(sql`
    with hit as (
      update ${issue} set sla_breached_at = ${now}
      where ${issue.slaDueAt} <= ${now} and ${issue.slaBreachedAt} is null and ${openIssue}
      returning ${issue.id}, ${issue.workspaceId}, ${issue.slaDueAt}
    )
    insert into ${issueEvent} (workspace_id, issue_id, type, data)
    select workspace_id, id, 'sla_breached', jsonb_build_object('dueAt', sla_due_at)
    from hit
    returning issue_id as id, workspace_id as "workspaceId"
  `);
  const warned = await db.execute<FlaggedRow>(sql`
    with hit as (
      update ${issue} set sla_warned_at = ${now}
      where ${issue.slaDueAt} > ${now} and ${issue.slaWarnedAt} is null
        and ${issue.slaBreachedAt} is null
        and ${now} >= ${issue.slaStartedAt} + (${issue.slaDueAt} - ${issue.slaStartedAt}) * ${SLA_WARN_FRACTION}::float
        and ${openIssue}
      returning ${issue.id}, ${issue.workspaceId}, ${issue.slaDueAt}
    )
    insert into ${issueEvent} (workspace_id, issue_id, type, data)
    select workspace_id, id, 'sla_at_risk', jsonb_build_object('dueAt', sla_due_at)
    from hit
    returning issue_id as id, workspace_id as "workspaceId"
  `);
  return { breached: breached.rows, atRisk: warned.rows };
}
