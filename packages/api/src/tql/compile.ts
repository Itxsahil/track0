import { member, user } from "@track0/db/schema/auth";
import {
  comment,
  customField,
  cycle,
  issue,
  issueFieldValue,
  issueLabel,
  issueRelation,
  label,
  project,
  projectTeam,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import type { SQL } from "drizzle-orm";
import { and, asc, desc, eq, inArray, not, or, sql } from "drizzle-orm";

import type { TeamAccess } from "../access";
import { canSeeProject, teamFilter, visibleTeamIds } from "../access";
import { identifierMatch, toPrefixQuery } from "../services/search";
import { slaStatusSql } from "../services/sla";
import type { Executor } from "../services/workspaces";
import type { Span } from "./errors";
import { TqlError } from "./errors";
import type { Comparison, QueryNode, TermNode } from "./parse";

export interface CompiledQuery {
  /** True if the query asks for archived issues (is:archived). */
  includeArchived: boolean;
  /** Empty unless the query has sort: terms. */
  orderBy: SQL[];
  where: SQL | undefined;
}

export interface CompileContext {
  access: TeamAccess;
  db: Executor;
  now: Date;
  userId: string;
  workspaceId: string;
}

// --- What the query can name ----------------------------------------------

const BUILT_IN_KEYS = [
  "assignee",
  "creator",
  "cycle",
  "due",
  "created",
  "updated",
  "completed",
  "estimate",
  "is",
  "label",
  "parent",
  "priority",
  "project",
  "sla",
  "sort",
  "state",
  "team",
  "title",
] as const;

const KEY_ALIASES: Record<string, (typeof BUILT_IN_KEYS)[number]> = {
  author: "creator",
  labels: "label",
  status: "state",
};

const PRIORITY_NAMES: Record<string, number> = {
  none: 0,
  "no priority": 0,
  urgent: 1,
  high: 2,
  medium: 3,
  low: 4,
};

const IS_VALUES = [
  "open",
  "closed",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "archived",
  "blocked",
  "blocking",
  "overdue",
  "triage",
] as const;

/** sla: values, as written in queries (hyphens; underscores work too). */
const SLA_VALUES = [
  "on-track",
  "at-risk",
  "breached",
  "met",
  "missed",
  "none",
] as const;

const SORT_KEYS = [
  "priority",
  "created",
  "updated",
  "due",
  "title",
  "identifier",
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const RELATIVE_PATTERN = /^(?<sign>[+-])(?<amount>\d{1,4})(?<unit>[dw])$/u;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const NUMBER_PATTERN = /^-?\d+(?:\.\d+)?$/u;
const NEEDS_QUOTES = /[\s,()":]/u;
const WHITESPACE = /\s+/u;
const PRIORITY_DIGIT = /^[0-4]$/u;
const IDENTIFIER = /^(?<key>[a-z][a-z0-9]{1,6})-(?<number>\d{1,9})$/iu;

interface Vocabulary {
  cycles: {
    id: string;
    teamId: string;
    number: number;
    name: string | null;
    startsAt: Date;
    endsAt: Date;
  }[];
  fields: {
    id: string;
    name: string;
    type: string;
    options: { id: string; name: string }[];
  }[];
  labels: { id: string; name: string }[];
  members: { id: string; name: string; email: string }[];
  projects: { id: string; name: string }[];
  states: { id: string; name: string }[];
  teams: { id: string; key: string; name: string }[];
}

/** Every key the query uses, so only the lookups it needs are loaded. */
function keysOf(node: QueryNode, keys = new Set<string>()): Set<string> {
  if (node.kind === "term") {
    keys.add(node.key === null ? "" : (KEY_ALIASES[node.key] ?? node.key));
  } else if (node.kind === "not") {
    keysOf(node.item, keys);
  } else {
    for (const item of node.items) {
      keysOf(item, keys);
    }
  }
  return keys;
}

function isBuiltIn(key: string) {
  return BUILT_IN_KEYS.some((known) => known === key);
}

async function loadVocabulary(
  context: CompileContext,
  keys: Set<string>
): Promise<Vocabulary> {
  const { db, workspaceId, access } = context;
  const teamIds = visibleTeamIds(access);
  const needs = (key: string) => keys.has(key);
  const custom = [...keys].some((key) => key !== "" && !isBuiltIn(key));
  const none = Promise.resolve([]);

  const [teams, states, labels, members, cycles, projects, fields] =
    await Promise.all([
      db
        .select({ id: team.id, key: team.key, name: team.name })
        .from(team)
        .where(
          and(eq(team.workspaceId, workspaceId), teamFilter(team.id, teamIds))
        ),
      needs("state")
        ? db
            .select({ id: workflowState.id, name: workflowState.name })
            .from(workflowState)
            .where(
              and(
                eq(workflowState.workspaceId, workspaceId),
                teamFilter(workflowState.teamId, teamIds)
              )
            )
        : none,
      needs("label")
        ? db
            .select({ id: label.id, name: label.name, teamId: label.teamId })
            .from(label)
            .where(eq(label.workspaceId, workspaceId))
        : none,
      needs("assignee") || needs("creator")
        ? db
            .select({ id: user.id, name: user.name, email: user.email })
            .from(member)
            .innerJoin(user, eq(user.id, member.userId))
            .where(eq(member.organizationId, workspaceId))
        : none,
      needs("cycle")
        ? db
            .select({
              id: cycle.id,
              teamId: cycle.teamId,
              number: cycle.number,
              name: cycle.name,
              startsAt: cycle.startsAt,
              endsAt: cycle.endsAt,
            })
            .from(cycle)
            .where(
              and(
                eq(cycle.workspaceId, workspaceId),
                teamFilter(cycle.teamId, teamIds)
              )
            )
        : none,
      needs("project")
        ? db
            .select({
              id: project.id,
              name: project.name,
              teamIds: sql<string[]>`coalesce((
                select array_agg(${projectTeam.teamId}) from ${projectTeam}
                where ${projectTeam.projectId} = ${project.id}
              ), '{}')`,
            })
            .from(project)
            .where(eq(project.workspaceId, workspaceId))
        : none,
      custom
        ? db
            .select({
              id: customField.id,
              teamId: customField.teamId,
              name: customField.name,
              type: customField.type,
              options: customField.options,
            })
            .from(customField)
            .where(eq(customField.workspaceId, workspaceId))
        : none,
    ]);

  const seen = (teamId: string | null) =>
    teamId === null || access.all || access.teamIds.includes(teamId);
  return {
    teams,
    states,
    labels: labels.filter((row) => seen(row.teamId)),
    // Guests don't see email addresses, so they can't match on them.
    members:
      access.role === "guest"
        ? members.map((row) => ({ ...row, email: "" }))
        : members,
    cycles,
    projects: projects.filter((row) => canSeeProject(access, row.teamIds)),
    fields: fields.filter((row) => seen(row.teamId)),
  };
}

// --- Helpers ----------------------------------------------------------------

/**
 * Edits needed to turn a into b, counting a swap of two neighbouring
 * letters as one edit, the most common typo ("bgu" for "bug").
 */
function editDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_row, rowIndex) =>
    Array.from({ length: b.length + 1 }, (_column, columnIndex) =>
      rowIndex === 0 ? columnIndex : rowIndex
    )
  );
  const at = (i: number, j: number) => rows[i]?.[j] ?? 0;
  for (let i = 1; i <= a.length; i += 1) {
    const row = rows[i] ?? [];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        at(i - 1, j) + 1,
        at(i, j - 1) + 1,
        at(i - 1, j - 1) + cost
      );
      const swapped =
        i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      if (swapped) {
        best = Math.min(best, at(i - 2, j - 2) + 1);
      }
      row[j] = best;
    }
  }
  return at(a.length, b.length);
}

/** " Did you mean "x"?" for a near miss, or an empty string. */
function suggest(given: string, candidates: string[]): string {
  const target = given.toLowerCase();
  let best: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const distance = editDistance(target, candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  const close = Math.max(1, Math.floor(target.length / 3));
  return best !== undefined && bestDistance <= close
    ? ` Did you mean "${best}"?`
    : "";
}

function quoteIfNeeded(text: string) {
  return NEEDS_QUOTES.test(text) ? `"${text}"` : text;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Escapes LIKE wildcards so a typed % or _ matches itself. */
function contains(text: string) {
  return `%${text.replace(/[\\%_]/gu, (char) => `\\${char}`)}%`;
}

function anyOf(conditions: SQL[]): SQL {
  return conditions.length === 1 && conditions[0]
    ? conditions[0]
    : (or(...conditions) ?? sql`false`);
}

function noComparison(term: TermNode, key: string) {
  if (term.op !== "=") {
    throw new TqlError(`${key} can't be compared with ${term.op}`, term);
  }
}

function dayString(date: Date) {
  return date.toISOString().slice(0, 10);
}

function startOfDay(date: Date) {
  return new Date(`${dayString(date)}T00:00:00.000Z`);
}

type DateValue = { kind: "day"; start: Date } | { kind: "instant"; at: Date };

/** YYYY-MM-DD, today, yesterday, tomorrow, or -7d / +2w from now. */
function parseDate(value: string, now: Date, span: Span, key: string) {
  const lower = value.toLowerCase();
  const today = startOfDay(now);
  const shifts: Record<string, number> = {
    today: 0,
    yesterday: -1,
    tomorrow: 1,
  };
  const shift = shifts[lower];
  if (shift !== undefined) {
    return {
      kind: "day",
      start: new Date(today.getTime() + shift * DAY_MS),
    } satisfies DateValue;
  }
  if (DAY_PATTERN.test(value)) {
    const start = new Date(`${value}T00:00:00.000Z`);
    if (!Number.isNaN(start.getTime()) && dayString(start) === value) {
      return { kind: "day", start } satisfies DateValue;
    }
  }
  const relative = RELATIVE_PATTERN.exec(lower)?.groups;
  if (relative) {
    const { sign, amount, unit } = relative;
    const days = Number(amount) * (unit === "w" ? 7 : 1);
    const offset = (sign === "-" ? -days : days) * DAY_MS;
    return {
      kind: "instant",
      at: new Date(now.getTime() + offset),
    } satisfies DateValue;
  }
  throw new TqlError(
    `${key}: takes a date like 2027-01-31, today, -7d (7 days ago) or +2w`,
    span
  );
}

/** Compares a timestamp column with a date; a day covers all of it. */
function compareTimestamp(
  column: SQL,
  op: Comparison,
  value: DateValue,
  span: Span,
  key: string
): SQL {
  if (value.kind === "instant") {
    if (op === "=") {
      throw new TqlError(
        `Use ${key}:>-7d for "in the last 7 days", or ${key}:<-7d for "before that"`,
        span
      );
    }
    return op === ">" || op === ">="
      ? sql`${column} >= ${value.at}`
      : sql`${column} < ${value.at}`;
  }
  const { start } = value;
  const end = new Date(start.getTime() + DAY_MS);
  switch (op) {
    case ">":
      return sql`${column} >= ${end}`;
    case ">=":
      return sql`${column} >= ${start}`;
    case "<":
      return sql`${column} < ${start}`;
    case "<=":
      return sql`${column} < ${end}`;
    default:
      return sql`(${column} >= ${start} and ${column} < ${end})`;
  }
}

/** Compares a YYYY-MM-DD text or date column with a date. */
function compareDay(column: SQL, op: Comparison, value: DateValue): SQL {
  const day = dayString(value.kind === "day" ? value.start : value.at);
  const operators: Record<Comparison, SQL> = {
    "=": sql`=`,
    ">": sql`>`,
    ">=": sql`>=`,
    "<": sql`<`,
    "<=": sql`<=`,
  };
  return sql`${column} ${operators[op]} ${day}`;
}

function compareNumber(column: SQL, op: Comparison, value: number): SQL {
  switch (op) {
    case ">":
      return sql`${column} > ${value}`;
    case ">=":
      return sql`${column} >= ${value}`;
    case "<":
      return sql`${column} < ${value}`;
    case "<=":
      return sql`${column} <= ${value}`;
    default:
      return sql`${column} = ${value}`;
  }
}

function parseNumber(value: string, span: Span, key: string) {
  if (!NUMBER_PATTERN.test(value)) {
    throw new TqlError(`${key}: takes a number, not "${value}"`, span);
  }
  return Number(value);
}

// --- Compiling ----------------------------------------------------------------

/** Bare words: identifier, or words in the title or description. */
function textCondition(term: TermNode): SQL {
  const [value = ""] = term.values;
  const conditions: SQL[] = [];
  const identifier = identifierMatch(value);
  if (identifier) {
    conditions.push(identifier);
  }
  const prefix = toPrefixQuery(value);
  if (prefix) {
    const tsquery = sql`to_tsquery('simple', ${prefix})`;
    // Words in the title, the description or any of the issue's comments.
    conditions.push(
      sql`${issue.searchVector} @@ ${tsquery}`,
      sql`exists (select 1 from ${comment} where ${comment.issueId} = ${issue.id} and ${comment.searchVector} @@ ${tsquery})`
    );
  }
  if (conditions.length === 0) {
    throw new TqlError(
      `Search for words or an identifier, not "${value}"`,
      term
    );
  }
  return anyOf(conditions);
}

function priorityCondition(term: TermNode): SQL {
  if (term.op !== "=") {
    throw new TqlError(
      "priority takes names, not comparisons: priority:urgent,high",
      term
    );
  }
  const values = term.values.map((value) => {
    const lower = value.toLowerCase();
    const named = PRIORITY_NAMES[lower];
    if (named !== undefined) {
      return named;
    }
    if (PRIORITY_DIGIT.test(lower)) {
      return Number(lower);
    }
    throw new TqlError(
      `priority: takes urgent, high, medium, low or none, not "${value}".${suggest(
        value,
        Object.keys(PRIORITY_NAMES)
      )}`,
      term
    );
  });
  return inArray(issue.priority, values);
}

function estimateCondition(term: TermNode): SQL {
  return anyOf(
    term.values.map((value) => {
      if (value.toLowerCase() === "none") {
        noComparison(term, "estimate:none");
        return sql`${issue.estimate} is null`;
      }
      return compareNumber(
        sql`${issue.estimate}`,
        term.op,
        parseNumber(value, term, "estimate")
      );
    })
  );
}

function parentCondition(term: TermNode): SQL {
  noComparison(term, "parent");
  return anyOf(
    term.values.map((value) => {
      if (value.toLowerCase() === "none") {
        return sql`${issue.parentId} is null`;
      }
      const match = IDENTIFIER.exec(value)?.groups;
      if (!match) {
        throw new TqlError(
          "parent: takes an identifier like ENG-12, or none",
          term
        );
      }
      return sql`exists (
        select 1 from ${issue} as parent
        join ${team} as parent_team on parent_team.id = parent.team_id
        where parent.id = ${issue.parentId}
          and parent_team.key = ${match.key?.toUpperCase() ?? ""}
          and parent.number = ${Number(match.number)}
      )`;
    })
  );
}

class Compiler {
  includeArchived = false;
  private readonly context: CompileContext;
  private readonly vocabulary: Vocabulary;

  constructor(context: CompileContext, vocabulary: Vocabulary) {
    this.context = context;
    this.vocabulary = vocabulary;
  }

  node(node: QueryNode): SQL {
    switch (node.kind) {
      case "and":
        return and(...node.items.map((item) => this.node(item))) ?? sql`true`;
      case "or":
        return or(...node.items.map((item) => this.node(item))) ?? sql`false`;
      case "not":
        if (node.item.kind === "term" && node.item.key === "sort") {
          throw new TqlError("sort: can't be negated", node);
        }
        return not(this.node(node.item));
      default:
        return this.term(node);
    }
  }

  private term(term: TermNode): SQL {
    if (term.key === null) {
      return textCondition(term);
    }
    const key = KEY_ALIASES[term.key] ?? term.key;
    switch (key) {
      case "team":
        return this.team(term);
      case "state":
        return this.state(term);
      case "assignee":
        return this.person(term, issue.assigneeId, "assignee");
      case "creator":
        return this.person(term, issue.creatorId, "creator");
      case "label":
        return this.label(term);
      case "priority":
        return priorityCondition(term);
      case "estimate":
        return estimateCondition(term);
      case "sla":
        return this.sla(term);
      case "is":
        return this.is(term);
      case "due":
        return this.date(term, "due");
      case "created":
      case "updated":
      case "completed":
        return this.date(term, key);
      case "cycle":
        return this.cycle(term);
      case "project":
        return this.project(term);
      case "parent":
        return parentCondition(term);
      case "title":
        noComparison(term, "title");
        return anyOf(
          term.values.map(
            (value) => sql`${issue.title} ilike ${contains(value)}`
          )
        );
      case "sort":
        throw new TqlError(
          "sort: goes at the top level, not inside OR or parentheses",
          term
        );
      default:
        return this.customField(term, key);
    }
  }

  private team(term: TermNode): SQL {
    noComparison(term, "team");
    const { teams } = this.vocabulary;
    const ids = term.values.map((value) => {
      const found = teams.find(
        (row) => same(row.key, value) || same(row.name, value)
      );
      if (!found) {
        throw new TqlError(
          `No team "${value}".${suggest(
            value,
            teams.map((row) => row.key)
          )}`,
          term
        );
      }
      return found.id;
    });
    return inArray(issue.teamId, ids);
  }

  private state(term: TermNode): SQL {
    noComparison(term, "state");
    const { states } = this.vocabulary;
    const ids = term.values.flatMap((value) => {
      const found = states.filter((row) => same(row.name, value));
      if (found.length === 0) {
        const names = [...new Set(states.map((row) => row.name))];
        throw new TqlError(
          `No state "${value}".${suggest(value, names)} For a kind of state, use is:started, is:completed and so on.`,
          term
        );
      }
      return found.map((row) => row.id);
    });
    return inArray(issue.stateId, ids);
  }

  /** me, none, a name (full, or the start of one), or an email. */
  private person(term: TermNode, column: typeof issue.assigneeId, key: string) {
    noComparison(term, key);
    const { members } = this.vocabulary;
    const conditions = term.values.map((value) => {
      const lower = value.toLowerCase();
      if (lower === "me") {
        return eq(column, this.context.userId);
      }
      if (lower === "none") {
        return sql`${column} is null`;
      }
      const exact = members.filter(
        (row) => same(row.name, value) || (row.email && same(row.email, value))
      );
      const matches =
        exact.length > 0
          ? exact
          : members.filter((row) =>
              row.name
                .toLowerCase()
                .split(WHITESPACE)
                .some((word) => word.startsWith(lower))
            );
      if (matches.length === 0) {
        throw new TqlError(
          `Nobody called "${value}" in this workspace.${suggest(
            value,
            members.map((row) => row.name)
          )}`,
          term
        );
      }
      if (matches.length > 1) {
        const names = matches.map((row) => row.name).join(", ");
        throw new TqlError(
          `"${value}" could be ${names}. Use the full name in quotes.`,
          term
        );
      }
      return eq(column, matches[0]?.id ?? "");
    });
    return anyOf(conditions);
  }

  private label(term: TermNode): SQL {
    noComparison(term, "label");
    const { labels } = this.vocabulary;
    const conditions = term.values.map((value) => {
      if (value.toLowerCase() === "none") {
        return sql`not exists (select 1 from ${issueLabel} where ${issueLabel.issueId} = ${issue.id})`;
      }
      const ids = labels
        .filter((row) => same(row.name, value))
        .map((row) => row.id);
      if (ids.length === 0) {
        const names = [...new Set(labels.map((row) => row.name))];
        throw new TqlError(
          `No label "${value}".${suggest(value, names)}`,
          term
        );
      }
      return sql`exists (select 1 from ${issueLabel} where ${issueLabel.issueId} = ${issue.id} and ${inArray(issueLabel.labelId, ids)})`;
    });
    return anyOf(conditions);
  }

  private sla(term: TermNode): SQL {
    noComparison(term, "sla");
    const statuses = term.values.map((value) => {
      const written = value.toLowerCase().replaceAll("_", "-");
      const known = SLA_VALUES.find((candidate) => candidate === written);
      if (!known) {
        throw new TqlError(
          `sla: takes ${SLA_VALUES.join(", ")}, not "${value}".${suggest(value, [...SLA_VALUES])}`,
          term
        );
      }
      return known.replace("-", "_");
    });
    return sql`${slaStatusSql(this.context.now)} in (${sql.join(
      statuses.map((status) => sql`${status}`),
      sql`, `
    )})`;
  }

  private is(term: TermNode): SQL {
    noComparison(term, "is");
    const today = dayString(this.context.now);
    const conditions = term.values.map((value) => {
      const lower = value.toLowerCase();
      switch (lower) {
        case "open":
          return sql`${workflowState.category} not in ('completed', 'canceled')`;
        case "closed":
          return sql`${workflowState.category} in ('completed', 'canceled')`;
        case "backlog":
        case "unstarted":
        case "started":
        case "completed":
        case "canceled":
          return sql`${workflowState.category} = ${lower}`;
        case "archived":
          this.includeArchived = true;
          return sql`${issue.archivedAt} is not null`;
        case "blocked":
          return sql`exists (
            select 1 from ${issueRelation}
            join ${issue} as blocker on blocker.id = ${issueRelation.issueId}
            where ${issueRelation.relatedIssueId} = ${issue.id}
              and ${issueRelation.type} = 'blocks'
              and blocker.archived_at is null
              and blocker.completed_at is null and blocker.canceled_at is null
          )`;
        case "blocking":
          return sql`exists (
            select 1 from ${issueRelation}
            join ${issue} as blocked on blocked.id = ${issueRelation.relatedIssueId}
            where ${issueRelation.issueId} = ${issue.id}
              and ${issueRelation.type} = 'blocks'
              and blocked.archived_at is null
              and blocked.completed_at is null and blocked.canceled_at is null
          )`;
        case "overdue":
          return sql`(${issue.dueDate} < ${today} and ${workflowState.category} not in ('completed', 'canceled'))`;
        case "triage":
          return sql`${issue.inTriage}`;
        default:
          throw new TqlError(
            `is: takes ${IS_VALUES.join(", ")}, not "${value}".${suggest(value, [...IS_VALUES])}`,
            term
          );
      }
    });
    return anyOf(conditions);
  }

  private date(
    term: TermNode,
    key: "due" | "created" | "updated" | "completed"
  ) {
    const columns = {
      due: issue.dueDate,
      created: issue.createdAt,
      updated: issue.updatedAt,
      completed: issue.completedAt,
    };
    const column = sql`${columns[key]}`;
    return anyOf(
      term.values.map((value) => {
        if (value.toLowerCase() === "none") {
          noComparison(term, `${key}:none`);
          return sql`${column} is null`;
        }
        const parsed = parseDate(value, this.context.now, term, key);
        return key === "due"
          ? compareDay(column, term.op, parsed)
          : compareTimestamp(column, term.op, parsed, term, key);
      })
    );
  }

  /** current, next, previous, none, a number (Cycle 7) or a name. */
  private cycle(term: TermNode): SQL {
    noComparison(term, "cycle");
    const { cycles } = this.vocabulary;
    const now = this.context.now.getTime();
    const perTeam = (
      pick: (rows: Vocabulary["cycles"]) => string | undefined
    ) => {
      const byTeam = new Map<string, Vocabulary["cycles"]>();
      for (const row of cycles) {
        byTeam.set(row.teamId, [...(byTeam.get(row.teamId) ?? []), row]);
      }
      return [...byTeam.values()]
        .map(pick)
        .filter((id): id is string => id !== undefined);
    };
    const ids = term.values.flatMap((value) => {
      const lower = value.toLowerCase();
      if (lower === "none") {
        return [];
      }
      if (lower === "current") {
        return cycles
          .filter(
            (row) => row.startsAt.getTime() <= now && now < row.endsAt.getTime()
          )
          .map((row) => row.id);
      }
      if (lower === "next") {
        return perTeam(
          (rows) =>
            rows
              .filter((row) => row.startsAt.getTime() > now)
              .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0]
              ?.id
        );
      }
      if (lower === "previous") {
        return perTeam(
          (rows) =>
            rows
              .filter((row) => row.endsAt.getTime() <= now)
              .sort((a, b) => b.endsAt.getTime() - a.endsAt.getTime())[0]?.id
        );
      }
      const found = cycles.filter(
        (row) =>
          String(row.number) === value || (row.name && same(row.name, value))
      );
      if (found.length === 0) {
        throw new TqlError(
          `No cycle "${value}". Try cycle:current, cycle:next, cycle:previous, a cycle number or none.`,
          term
        );
      }
      return found.map((row) => row.id);
    });
    const conditions: SQL[] = [];
    if (term.values.some((value) => value.toLowerCase() === "none")) {
      conditions.push(sql`${issue.cycleId} is null`);
    }
    // "current" with no current cycle simply matches nothing.
    if (ids.length > 0 || conditions.length === 0) {
      conditions.push(
        ids.length > 0 ? inArray(issue.cycleId, ids) : sql`false`
      );
    }
    return anyOf(conditions);
  }

  private project(term: TermNode): SQL {
    noComparison(term, "project");
    const { projects } = this.vocabulary;
    return anyOf(
      term.values.map((value) => {
        if (value.toLowerCase() === "none") {
          return sql`${issue.projectId} is null`;
        }
        const ids = projects
          .filter((row) => same(row.name, value))
          .map((row) => row.id);
        if (ids.length === 0) {
          throw new TqlError(
            `No project "${value}".${suggest(
              value,
              projects.map((row) => row.name)
            )}`,
            term
          );
        }
        return inArray(issue.projectId, ids);
      })
    );
  }

  private customField(term: TermNode, key: string): SQL {
    const fields = this.vocabulary.fields.filter((row) => same(row.name, key));
    if (fields.length === 0) {
      const known = [
        ...BUILT_IN_KEYS,
        ...this.vocabulary.fields.map((row) => row.name),
      ];
      throw new TqlError(
        `Unknown filter "${key}".${suggest(key, known)} Filters: ${BUILT_IN_KEYS.filter(
          (name) => name !== "sort"
        ).join(", ")}, sort, or a custom field's name.`,
        term
      );
    }
    return anyOf(fields.map((field) => this.fieldCondition(term, field)));
  }

  private fieldCondition(term: TermNode, field: Vocabulary["fields"][number]) {
    const value = sql`${issueFieldValue.value}`;
    const text = sql`(${issueFieldValue.value} #>> '{}')`;
    const has = (condition: SQL) =>
      sql`exists (select 1 from ${issueFieldValue} where ${issueFieldValue.issueId} = ${issue.id} and ${issueFieldValue.fieldId} = ${field.id} and ${condition})`;
    const name = quoteIfNeeded(field.name);
    return anyOf(
      term.values.map((given) => {
        if (given.toLowerCase() === "none") {
          noComparison(term, `${name}:none`);
          return not(has(sql`true`));
        }
        switch (field.type) {
          case "select": {
            noComparison(term, name);
            const option = field.options.find((entry) =>
              same(entry.name, given)
            );
            if (!option) {
              throw new TqlError(
                `${field.name} has no option "${given}".${suggest(
                  given,
                  field.options.map((entry) => entry.name)
                )} Options: ${field.options.map((entry) => entry.name).join(", ")}.`,
                term
              );
            }
            return has(sql`${text} = ${option.id}`);
          }
          case "checkbox": {
            noComparison(term, name);
            const lower = given.toLowerCase();
            if (["yes", "true"].includes(lower)) {
              return has(sql`${value} = 'true'::jsonb`);
            }
            if (["no", "false"].includes(lower)) {
              return not(has(sql`${value} = 'true'::jsonb`));
            }
            throw new TqlError(`${field.name} takes yes or no`, term);
          }
          case "number":
            return has(
              compareNumber(
                sql`(${text})::numeric`,
                term.op,
                parseNumber(given, term, field.name)
              )
            );
          case "date":
            return has(
              compareDay(
                text,
                term.op,
                parseDate(given, this.context.now, term, field.name)
              )
            );
          default:
            noComparison(term, name);
            return has(sql`${text} ilike ${contains(given)}`);
        }
      })
    );
  }
}

/** Pulls top-level sort: terms out of the tree, as ORDER BY clauses. */
function splitSort(node: QueryNode): {
  rest: QueryNode | null;
  orderBy: SQL[];
} {
  const items = node.kind === "and" ? node.items : [node];
  const orderBy: SQL[] = [];
  const rest: QueryNode[] = [];
  for (const item of items) {
    if (item.kind !== "term" || item.key !== "sort") {
      rest.push(item);
      continue;
    }
    noComparison(item, "sort");
    for (const value of item.values) {
      const descending = value.startsWith("-");
      const name = (descending ? value.slice(1) : value).toLowerCase();
      const flip = (clause: SQL, reverse: SQL) =>
        descending ? reverse : clause;
      switch (name) {
        case "priority":
          // Urgent first, no priority last.
          orderBy.push(
            flip(
              sql`(${issue.priority} = 0), ${issue.priority} asc`,
              sql`(${issue.priority} = 0) desc, ${issue.priority} desc`
            )
          );
          break;
        case "created":
          orderBy.push(flip(desc(issue.createdAt), asc(issue.createdAt)));
          break;
        case "updated":
          orderBy.push(flip(desc(issue.updatedAt), asc(issue.updatedAt)));
          break;
        case "due":
          orderBy.push(
            flip(
              sql`${issue.dueDate} asc nulls last`,
              sql`${issue.dueDate} desc nulls last`
            )
          );
          break;
        case "title":
          orderBy.push(flip(asc(issue.title), desc(issue.title)));
          break;
        case "identifier":
          orderBy.push(
            flip(
              sql`${team.key} asc, ${issue.number} asc`,
              sql`${team.key} desc, ${issue.number} desc`
            )
          );
          break;
        default:
          throw new TqlError(
            `sort: takes ${SORT_KEYS.join(", ")} (add - to reverse, as in sort:-created), not "${value}".${suggest(name, [...SORT_KEYS])}`,
            item
          );
      }
    }
  }
  if (rest.length === 0) {
    return { rest: null, orderBy };
  }
  const only = rest.length === 1 ? rest[0] : undefined;
  return {
    rest: only ?? { ...node, kind: "and", items: rest },
    orderBy,
  };
}

/** Every name a query can use, for suggestions while typing. */
export interface QueryVocabulary {
  cycles: string[];
  fields: { name: string; type: string; options: string[] }[];
  labels: string[];
  people: string[];
  projects: string[];
  states: string[];
  teams: { key: string; name: string }[];
}

const unique = (values: string[]) =>
  [...new Set(values)].sort((a, b) => a.localeCompare(b));

/**
 * The names the caller may use in a query: only teams they can see, and
 * the states, labels, cycles, projects and fields within them. People
 * come by name only, never email.
 */
export async function loadQueryVocabulary(
  context: CompileContext
): Promise<QueryVocabulary> {
  // Any key that isn't built in makes loadVocabulary load custom fields.
  const vocabulary = await loadVocabulary(
    context,
    new Set([...BUILT_IN_KEYS, "\u0000custom fields"])
  );
  return {
    teams: vocabulary.teams.map(({ key, name }) => ({ key, name })),
    states: unique(vocabulary.states.map((row) => row.name)),
    labels: unique(vocabulary.labels.map((row) => row.name)),
    people: unique(vocabulary.members.map((row) => row.name)),
    projects: unique(vocabulary.projects.map((row) => row.name)),
    cycles: unique(
      vocabulary.cycles.flatMap((row) =>
        row.name ? [String(row.number), row.name] : [String(row.number)]
      )
    ),
    fields: vocabulary.fields.map((row) => ({
      name: row.name,
      type: row.type,
      options: row.options.map((option) => option.name),
    })),
  };
}

/** Turns a parsed query into SQL over selectIssues' issue, team and state. */
export async function compileQuery(
  node: QueryNode,
  context: CompileContext
): Promise<CompiledQuery> {
  const { rest, orderBy } = splitSort(node);
  if (!rest) {
    return { where: undefined, orderBy, includeArchived: false };
  }
  const vocabulary = await loadVocabulary(context, keysOf(rest));
  const compiler = new Compiler(context, vocabulary);
  const where = compiler.node(rest);
  return { where, orderBy, includeArchived: compiler.includeArchived };
}
