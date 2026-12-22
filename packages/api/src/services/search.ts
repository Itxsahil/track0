import { comment, issue, team } from "@track0/db/schema/tracker";
import type { SQL } from "drizzle-orm";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { teamFilter } from "../access";
import { selectIssues } from "./issues";
import type { Executor } from "./workspaces";

const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const MAX_TOKENS = 8;
const IDENTIFIER_PATTERN = /^(?<key>[A-Za-z][A-Za-z0-9]{1,6})-(?<number>\d+)$/u;
const NUMBER_PATTERN = /^\d+$/u;

/** Marks the start and end of a matched word in a snippet. */
export const HIGHLIGHT_START = "\u0002";
export const HIGHLIGHT_END = "\u0003";

/**
 * Turns what someone typed into a tsquery that matches every word as a
 * prefix: "fix logi" → "fix:* & logi:*". Only letters and digits survive,
 * so nothing typed can change the query's syntax.
 */
export function toPrefixQuery(text: string): string | null {
  const tokens = text.toLowerCase().match(TOKEN_PATTERN)?.slice(0, MAX_TOKENS);
  if (!tokens || tokens.length === 0) {
    return null;
  }
  return tokens.map((token) => `${token}:*`).join(" & ");
}

/** An exact identifier (ENG-142) or bare number (142) someone typed. */
export function identifierMatch(text: string): SQL | null {
  const trimmed = text.trim();
  const match = IDENTIFIER_PATTERN.exec(trimmed);
  if (match?.groups) {
    return sql`(${team.key} = ${match.groups.key?.toUpperCase() ?? ""} and ${issue.number} = ${Number(match.groups.number)})`;
  }
  if (NUMBER_PATTERN.test(trimmed) && trimmed.length < 10) {
    return sql`${issue.number} = ${Number(trimmed)}`;
  }
  return null;
}

export interface SearchIssuesInput {
  includeArchived?: boolean;
  limit?: number;
  query: string;
  teamId?: string;
  /** Only these teams' issues (the caller's visible teams). */
  teamIds?: string[];
  workspaceId: string;
}

const DEFAULT_LIMIT = 50;

/**
 * Finds issues by identifier, by words in the title, description or
 * comments (Postgres full-text, prefix matching), or by a title that's
 * close to what was typed (pg_trgm, for typos). Best matches first.
 */
export async function searchIssues(db: Executor, input: SearchIssuesInput) {
  const text = input.query.trim().slice(0, 200);
  const prefix = toPrefixQuery(text);
  const identifier = identifierMatch(text);
  if (!(prefix || identifier)) {
    return [];
  }
  const tsquery = sql`to_tsquery('simple', ${prefix ?? ""})`;
  const inDocument = prefix
    ? sql`${issue.searchVector} @@ ${tsquery}`
    : sql`false`;
  const inComments = prefix
    ? sql`exists (select 1 from ${comment} where ${comment.issueId} = ${issue.id} and ${comment.searchVector} @@ ${tsquery})`
    : sql`false`;
  // `%` is pg_trgm's "similar enough" operator (similarity above 0.3).
  const similarTitle = sql`${issue.title} % ${text}`;
  const exactId = identifier ?? sql`false`;

  const filters: SQL[] = [
    eq(issue.workspaceId, input.workspaceId),
    or(exactId, inDocument, inComments, similarTitle) ?? sql`false`,
  ];
  if (input.teamId) {
    filters.push(eq(issue.teamId, input.teamId));
  }
  const visible = teamFilter(issue.teamId, input.teamIds);
  if (visible) {
    filters.push(visible);
  }
  if (!input.includeArchived) {
    filters.push(isNull(issue.archivedAt));
  }

  const rank = sql<number>`(
    (case when ${exactId} then 10 else 0 end)
    + (case when ${inDocument} then ts_rank(${issue.searchVector}, ${tsquery}) else 0 end)
    + similarity(${issue.title}, ${text})
    + (case when ${inComments} then 0.05 else 0 end)
  )`;
  const options = `StartSel=${HIGHLIGHT_START}, StopSel=${HIGHLIGHT_END}, MaxWords=18, MinWords=6, MaxFragments=1`;

  const rows = await selectIssues(db)
    .where(and(...filters))
    .orderBy(desc(rank), desc(issue.updatedAt))
    .limit(input.limit ?? DEFAULT_LIMIT);
  if (rows.length === 0 || !prefix) {
    return rows.map((row) => ({ ...row, snippet: null, inComments: false }));
  }

  // Snippets only for the issues shown, so ts_headline runs on a few rows.
  const extras = await db
    .select({
      id: issue.id,
      snippet: sql<string | null>`case
        when ${issue.description} is not null
          and to_tsvector('simple', ${issue.description}) @@ ${tsquery}
        then ts_headline('simple', ${issue.description}, ${tsquery}, ${options})
      end`,
      inComments: sql<boolean>`${inComments}`,
    })
    .from(issue)
    .where(
      inArray(
        issue.id,
        rows.map((row) => row.id)
      )
    );
  const byId = new Map(extras.map((row) => [row.id, row]));
  return rows.map((row) => ({
    ...row,
    snippet: byId.get(row.id)?.snippet ?? null,
    inComments: byId.get(row.id)?.inComments ?? false,
  }));
}
