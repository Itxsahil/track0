import type { StateCategory } from "@track0/zero";

import type { listIssues } from "./services/issues";
import { slaStatus } from "./sla-status";

/*
 * Turns an issue synced by Zero into the shape issues.list returns, so the
 * web app's lists and boards work the same with either source. Free of
 * database imports, because it runs in the browser.
 */

export type ListedIssue = Awaited<ReturnType<typeof listIssues>>[number];

/** What toIssue reads from a synced issue row and its relationships. */
export interface SyncedIssueRow {
  archivedAt: number | null;
  assigneeId: string | null;
  canceledAt: number | null;
  children: readonly { completedAt: number | null }[];
  completedAt: number | null;
  createdAt: number;
  creatorId: string | null;
  cycleId: string | null;
  description: string | null;
  dueDate: number | null;
  estimate: number | null;
  id: string;
  incomingRelations: readonly {
    source:
      | {
          archivedAt: number | null;
          canceledAt: number | null;
          completedAt: number | null;
        }
      | undefined;
  }[];
  inTriage: boolean;
  issueLabels: readonly { labelId: string }[];
  milestoneId: string | null;
  number: number;
  parentId: string | null;
  priority: number;
  projectId: string | null;
  slaDueAt: number | null;
  slaStartedAt: number | null;
  snoozedUntil: number | null;
  sortOrder: string;
  startedAt: number | null;
  state: { category: StateCategory; name: string } | undefined;
  stateId: string;
  team: { key: string } | undefined;
  teamId: string;
  title: string;
  updatedAt: number;
  workspaceId: string;
}

const toDate = (ms: number | null) => (ms === null ? null : new Date(ms));

/** A date column arrives as midnight UTC; the API sends "2027-01-31". */
const toDay = (ms: number | null) =>
  ms === null ? null : new Date(ms).toISOString().slice(0, 10);

function isOpenBlocker(source: SyncedIssueRow["incomingRelations"][number]) {
  return Boolean(
    source.source &&
      source.source.archivedAt === null &&
      source.source.completedAt === null &&
      source.source.canceledAt === null
  );
}

/**
 * One synced row as the API would list it, or null while its team or
 * state hasn't synced yet.
 */
export function toIssue(row: SyncedIssueRow, now: Date): ListedIssue | null {
  if (!(row.team && row.state)) {
    return null;
  }
  const slaDueAt = toDate(row.slaDueAt);
  const slaStartedAt = toDate(row.slaStartedAt);
  const completedAt = toDate(row.completedAt);
  const canceledAt = toDate(row.canceledAt);
  return {
    id: row.id,
    identifier: `${row.team.key}-${row.number}`,
    number: row.number,
    title: row.title,
    description: row.description,
    priority: row.priority,
    teamId: row.teamId,
    stateId: row.stateId,
    stateName: row.state.name,
    stateCategory: row.state.category,
    assigneeId: row.assigneeId,
    creatorId: row.creatorId,
    parentId: row.parentId,
    cycleId: row.cycleId,
    projectId: row.projectId,
    milestoneId: row.milestoneId,
    sortOrder: row.sortOrder,
    estimate: row.estimate,
    dueDate: toDay(row.dueDate),
    startedAt: toDate(row.startedAt),
    completedAt,
    canceledAt,
    archivedAt: toDate(row.archivedAt),
    inTriage: row.inTriage,
    snoozedUntil: toDate(row.snoozedUntil),
    slaStartedAt,
    slaDueAt,
    slaStatus: slaStatus(
      { canceledAt, completedAt, slaDueAt, slaStartedAt },
      now
    ),
    createdAt: new Date(row.createdAt),
    updatedAt: new Date(row.updatedAt),
    labelIds: row.issueLabels.map((entry) => entry.labelId).sort(),
    subIssueCount: row.children.length,
    subIssueDoneCount: row.children.filter(
      (child) => child.completedAt !== null
    ).length,
    blockedByCount: row.incomingRelations.filter(isOpenBlocker).length,
  };
}
