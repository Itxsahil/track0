import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import type {
  AutomationAction,
  AutomationTriggerConfig,
} from "@track0/db/schema/tracker";
import {
  automation,
  automationRun,
  issue,
  issueLabel,
  label,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";

import type { TeamAccess } from "../access";
import { compileTql } from "../tql";
import { createComment } from "./comments";
import { badRequest, notFound } from "./errors";
import {
  selectIssues,
  setIssueArchived,
  setIssueLabels,
  updateIssue,
} from "./issues";
import type { Executor, WorkspaceRole } from "./workspaces";
import { isMember } from "./workspaces";

/*
 * Automations: when something happens to an issue (or it sits unchanged
 * for days), and the issue matches an optional TQL query, run a few
 * actions. They act as track0 itself: no actor, with the automation's id
 * and name on every event they record. Events an automation caused never
 * start another automation, so rules can't loop.
 */

export type AutomationRow = typeof automation.$inferSelect;

/** Automations see every team in their workspace. */
const ALL_TEAMS: TeamAccess = { all: true, role: "owner", teamIds: [] };

/** Runs fn for each item, one after another, in order. */
function inOrder<T>(items: T[], fn: (item: T) => Promise<void>) {
  return items.reduce<Promise<void>>(
    (previous, item) => previous.then(() => fn(item)),
    Promise.resolve()
  );
}

interface TriggerEvent {
  data: Record<string, unknown>;
  /** For state_changed: the category of the new state. */
  toCategory?: string;
  type: string;
}

const idsIn = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];

function assigneeMatches(config: AutomationTriggerConfig, to: unknown) {
  if (config.assignee === "none") {
    return to === null;
  }
  if (config.assignee === "anyone") {
    return to !== null;
  }
  return true;
}

/** Whether this event is the kind the automation starts on. */
export function triggerMatches(
  rule: Pick<AutomationRow, "trigger" | "triggerConfig">,
  event: TriggerEvent
): boolean {
  const config = rule.triggerConfig;
  switch (rule.trigger) {
    case "issue_created":
      return event.type === "created";
    case "status_changed":
      return (
        event.type === "state_changed" &&
        (config.category === undefined || event.toCategory === config.category)
      );
    case "priority_changed":
      return (
        event.type === "priority_changed" &&
        (config.priority === undefined || event.data.to === config.priority)
      );
    case "label_added": {
      const added = idsIn(event.data.added);
      return (
        event.type === "labels_changed" &&
        (config.labelId === undefined
          ? added.length > 0
          : added.includes(config.labelId))
      );
    }
    case "assignee_changed":
      return (
        event.type === "assignee_changed" &&
        assigneeMatches(config, event.data.to)
      );
    case "commented":
      return event.type === "commented";
    case "stale":
      return false;
    default:
      return false;
  }
}

interface Target {
  archivedAt: Date | null;
  creatorId: string | null;
  id: string;
  teamId: string;
  workspaceId: string;
}

async function loadTarget(db: Executor, issueId: string) {
  const [row] = await db
    .select({
      id: issue.id,
      workspaceId: issue.workspaceId,
      teamId: issue.teamId,
      creatorId: issue.creatorId,
      archivedAt: issue.archivedAt,
    })
    .from(issue)
    .where(eq(issue.id, issueId))
    .limit(1);
  return row;
}

/** The TQL condition, compiled with access to every team. */
export function compileCondition(
  db: Executor,
  rule: Pick<AutomationRow, "condition" | "createdById" | "workspaceId">,
  now = new Date()
) {
  if (!rule.condition?.trim()) {
    return Promise.resolve(undefined);
  }
  return compileTql(rule.condition, {
    access: ALL_TEAMS,
    db,
    now,
    // "me" in a condition means whoever made the automation.
    userId: rule.createdById ?? "",
    workspaceId: rule.workspaceId,
  });
}

/** Whether the issue is in the rule's team and matches its condition. */
async function issueMatches(db: Executor, rule: AutomationRow, target: Target) {
  if (target.archivedAt || (rule.teamId && rule.teamId !== target.teamId)) {
    return false;
  }
  const compiled = await compileCondition(db, rule);
  if (!compiled?.where) {
    return true;
  }
  const rows = await selectIssues(db)
    .where(and(eq(issue.id, target.id), compiled.where))
    .limit(1);
  return rows.length > 0;
}

async function stateFor(
  db: Executor,
  teamId: string,
  action: Extract<AutomationAction, { type: "set_status" }>
) {
  const [state] = await db
    .select({ id: workflowState.id, name: workflowState.name })
    .from(workflowState)
    .where(
      and(
        eq(workflowState.teamId, teamId),
        "stateId" in action
          ? eq(workflowState.id, action.stateId)
          : eq(workflowState.category, action.category)
      )
    )
    .orderBy(asc(workflowState.position))
    .limit(1);
  if (!state) {
    throw badRequest(
      "stateId" in action
        ? "That status isn't in this issue's team"
        : `This issue's team has no ${action.category} status`
    );
  }
  return state;
}

async function labelsOf(db: Executor, issueId: string) {
  const rows = await db
    .select({ labelId: issueLabel.labelId })
    .from(issueLabel)
    .where(eq(issueLabel.issueId, issueId));
  return rows.map((row) => row.labelId);
}

/** Does one action; returns what it did, in a few words. */
async function runAction(
  db: Database,
  rule: AutomationRow,
  target: Target,
  action: AutomationAction
): Promise<string> {
  const acting = {
    workspaceId: target.workspaceId,
    issueId: target.id,
    actorId: null,
    eventData: { automationId: rule.id, automationName: rule.name },
  };
  switch (action.type) {
    case "set_status": {
      const state = await stateFor(db, target.teamId, action);
      await updateIssue(db, { ...acting, stateId: state.id });
      return `moved to ${state.name}`;
    }
    case "set_priority":
      await updateIssue(db, { ...acting, priority: action.priority });
      return "set priority";
    case "assign":
      await updateIssue(db, { ...acting, assigneeId: action.userId });
      return action.userId ? "assigned" : "unassigned";
    case "assign_creator":
      if (!target.creatorId) {
        throw badRequest("The issue has no creator to assign");
      }
      await updateIssue(db, { ...acting, assigneeId: target.creatorId });
      return "assigned to its creator";
    case "add_label":
    case "remove_label": {
      const current = await labelsOf(db, target.id);
      const labelIds =
        action.type === "add_label"
          ? [...current, action.labelId]
          : current.filter((id) => id !== action.labelId);
      await setIssueLabels(db, { ...acting, labelIds });
      return action.type === "add_label" ? "added a label" : "removed a label";
    }
    case "comment":
      await createComment(db, {
        workspaceId: target.workspaceId,
        issueId: target.id,
        authorId: null,
        automationId: rule.id,
        body: action.body,
        eventData: acting.eventData,
      });
      return "commented";
    case "archive":
      await setIssueArchived(db, { ...acting, archived: true });
      return "archived";
    default:
      throw new Error("Unknown action");
  }
}

/**
 * Runs an automation's actions on an issue, in order, stopping at the
 * first that fails, and logs the run.
 */
export async function runAutomation(
  db: Database,
  rule: AutomationRow,
  target: Target,
  eventId: string | null
) {
  const done: string[] = [];
  const failures: string[] = [];
  await inOrder(rule.actions, async (action) => {
    if (failures.length > 0) {
      return;
    }
    try {
      done.push(await runAction(db, rule, target, action));
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  });
  const [failure] = failures;
  const message = [done.join(", "), failure ? `failed: ${failure}` : ""]
    .filter(Boolean)
    .join("; ");
  await db.insert(automationRun).values({
    workspaceId: target.workspaceId,
    automationId: rule.id,
    issueId: target.id,
    eventId,
    ok: failure === undefined,
    message,
  });
  await db
    .update(automation)
    .set({ runCount: sql`${automation.runCount} + 1`, lastRunAt: new Date() })
    .where(eq(automation.id, rule.id));
}

interface ClaimedEvent extends Record<string, unknown> {
  data: Record<string, unknown>;
  id: string;
  issueId: string;
  type: string;
  workspaceId: string;
}

export interface AutomationTouch {
  issueId: string;
  workspaceId: string;
}

/**
 * Checks new issue events against enabled automations. Each batch is
 * claimed (marked checked) up front, skipping rows another server holds,
 * so every event is looked at once even with several servers.
 */
export async function processAutomationEvents(
  db: Database,
  limit = 100
): Promise<AutomationTouch[]> {
  const claimed = await db.execute<ClaimedEvent>(sql`
    update issue_event set automation_checked_at = now()
    where id in (
      select id from issue_event
      where automation_checked_at is null
      order by created_at, id
      limit ${limit}
      for update skip locked
    )
    returning id, workspace_id as "workspaceId", issue_id as "issueId", type, data, created_at
  `);
  // Changes automations made don't start more automations.
  const events = claimed.rows
    .filter((event) => event.data.automationId === undefined)
    .sort(
      (a, b) =>
        new Date(String(a.created_at)).getTime() -
        new Date(String(b.created_at)).getTime()
    );
  if (events.length === 0) {
    return [];
  }
  const rules = await db
    .select()
    .from(automation)
    .where(
      and(
        inArray(automation.workspaceId, [
          ...new Set(events.map((event) => event.workspaceId)),
        ]),
        eq(automation.enabled, true),
        ne(automation.trigger, "stale")
      )
    )
    .orderBy(asc(automation.createdAt));
  if (rules.length === 0) {
    return [];
  }
  const stateIds = events
    .filter((event) => event.type === "state_changed")
    .map((event) => event.data.to)
    .filter((id): id is string => typeof id === "string");
  const categories = new Map(
    stateIds.length > 0
      ? (
          await db
            .select({ id: workflowState.id, category: workflowState.category })
            .from(workflowState)
            .where(inArray(workflowState.id, stateIds))
        ).map((row) => [row.id, row.category])
      : []
  );

  const touched: AutomationTouch[] = [];
  await inOrder(events, async (event) => {
    const trigger = {
      type: event.type,
      data: event.data,
      toCategory: categories.get(String(event.data.to)),
    };
    const matching = rules.filter(
      (rule) =>
        rule.workspaceId === event.workspaceId && triggerMatches(rule, trigger)
    );
    await inOrder(matching, async (rule) => {
      try {
        const target = await loadTarget(db, event.issueId);
        if (target && (await issueMatches(db, rule, target))) {
          await runAutomation(db, rule, target, event.id);
          touched.push({ workspaceId: target.workspaceId, issueId: target.id });
        }
      } catch (error) {
        console.error(`[automations] ${rule.id} on event ${event.id}`, error);
      }
    });
  });
  return touched;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_BATCH = 50;

/**
 * Stale automations: open issues unchanged for the rule's days, that the
 * rule hasn't acted on since they last changed. Runs once a minute.
 */
export async function processStaleAutomations(
  db: Database,
  now = new Date()
): Promise<AutomationTouch[]> {
  const rules = await db
    .select()
    .from(automation)
    .where(and(eq(automation.enabled, true), eq(automation.trigger, "stale")));
  const touched: AutomationTouch[] = [];
  await inOrder(rules, async (rule) => {
    const days = rule.triggerConfig.days ?? 0;
    if (days <= 0) {
      return;
    }
    try {
      const compiled = await compileCondition(db, rule, now);
      const cutoff = new Date(now.getTime() - days * DAY_MS);
      const rows = await selectIssues(db)
        .where(
          and(
            eq(issue.workspaceId, rule.workspaceId),
            rule.teamId ? eq(issue.teamId, rule.teamId) : undefined,
            sql`${issue.archivedAt} is null`,
            sql`${workflowState.category} not in ('completed', 'canceled')`,
            sql`${issue.updatedAt} < ${cutoff}`,
            sql`not exists (select 1 from ${automationRun}
              where ${automationRun.automationId} = ${rule.id}
                and ${automationRun.issueId} = ${issue.id}
                and ${automationRun.createdAt} >= ${issue.updatedAt})`,
            compiled?.where
          )
        )
        .orderBy(asc(issue.updatedAt))
        .limit(STALE_BATCH);
      await inOrder(rows, async (row) => {
        const target = await loadTarget(db, row.id);
        if (target) {
          await runAutomation(db, rule, target, null);
          touched.push({ workspaceId: target.workspaceId, issueId: target.id });
        }
      });
    } catch (error) {
      console.error(`[automations] stale rule ${rule.id}`, error);
    }
  });
  return touched;
}

/** The latest runs of an automation, newest first. */
export function listAutomationRuns(
  db: Executor,
  workspaceId: string,
  automationId: string,
  limit = 20
) {
  return db
    .select({
      id: automationRun.id,
      issueId: automationRun.issueId,
      ok: automationRun.ok,
      message: automationRun.message,
      createdAt: automationRun.createdAt,
      identifier: sql<string>`(select t.key || '-' || i.number from ${issue} i join team t on t.id = i.team_id where i.id = ${automationRun.issueId})`,
      title: sql<string>`(select i.title from ${issue} i where i.id = ${automationRun.issueId})`,
    })
    .from(automationRun)
    .where(
      and(
        eq(automationRun.workspaceId, workspaceId),
        eq(automationRun.automationId, automationId)
      )
    )
    .orderBy(desc(automationRun.createdAt))
    .limit(limit);
}

// --- Managing automations ------------------------------------------------

export function assertCanManageAutomations(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can manage automations",
    });
  }
}

export interface AutomationInput {
  actions: AutomationAction[];
  condition?: string | null;
  enabled?: boolean;
  name: string;
  teamId?: string | null;
  trigger: AutomationRow["trigger"];
  triggerConfig: AutomationTriggerConfig;
}

async function assertLabelUsable(
  db: Executor,
  workspaceId: string,
  teamId: string | null | undefined,
  labelId: string
) {
  const [row] = await db
    .select({ teamId: label.teamId })
    .from(label)
    .where(and(eq(label.id, labelId), eq(label.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw badRequest("That label doesn't exist in this workspace");
  }
  if (row.teamId && row.teamId !== teamId) {
    throw badRequest(
      "That label belongs to one team, so the automation must be for that team"
    );
  }
}

async function assertActionValid(
  db: Executor,
  workspaceId: string,
  teamId: string | null | undefined,
  action: AutomationAction
) {
  switch (action.type) {
    case "set_status":
      if ("stateId" in action) {
        if (!teamId) {
          throw badRequest(
            "Pick a status category, or make the automation for one team to pick its status"
          );
        }
        await stateFor(db, teamId, action);
      }
      return;
    case "assign":
      if (action.userId && !(await isMember(db, workspaceId, action.userId))) {
        throw badRequest("That person isn't in this workspace");
      }
      return;
    case "add_label":
    case "remove_label":
      await assertLabelUsable(db, workspaceId, teamId, action.labelId);
      return;
    default:
      return;
  }
}

/** Checks references and the TQL condition before saving. */
async function validate(
  db: Executor,
  workspaceId: string,
  input: AutomationInput
) {
  if (input.teamId) {
    const [owner] = await db
      .select({ id: team.id })
      .from(team)
      .where(and(eq(team.id, input.teamId), eq(team.workspaceId, workspaceId)))
      .limit(1);
    if (!owner) {
      throw badRequest("That team doesn't exist in this workspace");
    }
  }
  if (input.trigger === "stale" && !input.triggerConfig.days) {
    throw badRequest("Say how many days without changes count as stale");
  }
  if (input.trigger === "label_added" && input.triggerConfig.labelId) {
    await assertLabelUsable(
      db,
      workspaceId,
      input.teamId,
      input.triggerConfig.labelId
    );
  }
  await inOrder(input.actions, (action) =>
    assertActionValid(db, workspaceId, input.teamId, action)
  );
  // Throws a BAD_REQUEST with the position of any mistake.
  await compileCondition(db, {
    condition: input.condition ?? null,
    createdById: null,
    workspaceId,
  });
}

/** The trigger's settings that apply to it, and nothing else. */
function configFor(input: AutomationInput): AutomationTriggerConfig {
  const config = input.triggerConfig;
  switch (input.trigger) {
    case "status_changed":
      return config.category ? { category: config.category } : {};
    case "priority_changed":
      return config.priority === undefined ? {} : { priority: config.priority };
    case "label_added":
      return config.labelId ? { labelId: config.labelId } : {};
    case "assignee_changed":
      return config.assignee ? { assignee: config.assignee } : {};
    case "stale":
      return { days: config.days };
    default:
      return {};
  }
}

const MAX_AUTOMATIONS = 100;

export async function createAutomation(
  db: Database,
  input: AutomationInput & { actorId: string; workspaceId: string }
) {
  await validate(db, input.workspaceId, input);
  const [{ count } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(automation)
    .where(eq(automation.workspaceId, input.workspaceId));
  if (count >= MAX_AUTOMATIONS) {
    throw badRequest(
      `A workspace can have up to ${MAX_AUTOMATIONS} automations`
    );
  }
  const [created] = await db
    .insert(automation)
    .values({
      workspaceId: input.workspaceId,
      teamId: input.teamId ?? null,
      name: input.name.trim(),
      enabled: input.enabled ?? true,
      trigger: input.trigger,
      triggerConfig: configFor(input),
      condition: input.condition?.trim() || null,
      actions: input.actions,
      createdById: input.actorId,
    })
    .returning();
  if (!created) {
    throw new Error("Automation insert returned no row");
  }
  return created;
}

async function findAutomation(db: Executor, workspaceId: string, id: string) {
  const [row] = await db
    .select()
    .from(automation)
    .where(and(eq(automation.id, id), eq(automation.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Automation");
  }
  return row;
}

export async function updateAutomation(
  db: Database,
  input: Partial<AutomationInput> & { id: string; workspaceId: string }
) {
  const current = await findAutomation(db, input.workspaceId, input.id);
  const next: AutomationInput = {
    name: input.name ?? current.name,
    teamId: input.teamId === undefined ? current.teamId : input.teamId,
    enabled: input.enabled ?? current.enabled,
    trigger: input.trigger ?? current.trigger,
    triggerConfig: input.triggerConfig ?? current.triggerConfig,
    condition:
      input.condition === undefined ? current.condition : input.condition,
    actions: input.actions ?? current.actions,
  };
  await validate(db, input.workspaceId, next);
  const [updated] = await db
    .update(automation)
    .set({
      name: next.name.trim(),
      teamId: next.teamId ?? null,
      enabled: next.enabled,
      trigger: next.trigger,
      triggerConfig: configFor(next),
      condition: next.condition?.trim() || null,
      actions: next.actions,
    })
    .where(eq(automation.id, current.id))
    .returning();
  return updated ?? current;
}

export async function deleteAutomation(
  db: Database,
  workspaceId: string,
  id: string
) {
  const current = await findAutomation(db, workspaceId, id);
  await db.delete(automation).where(eq(automation.id, current.id));
  return current;
}

export function listAutomations(db: Executor, workspaceId: string) {
  return db
    .select({
      automation,
      failedRecently: sql<number>`(select count(*)::int from ${automationRun}
        where ${automationRun.automationId} = ${automation.id} and not ${automationRun.ok}
          and ${automationRun.createdAt} > now() - interval '7 days')`,
    })
    .from(automation)
    .where(eq(automation.workspaceId, workspaceId))
    .orderBy(asc(automation.createdAt))
    .then((rows) =>
      rows.map((row) => ({
        ...row.automation,
        failedRecently: row.failedRecently,
      }))
    );
}
