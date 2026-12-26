"use client";

import { useQuery, useZero } from "@rocicorp/zero/react";
import type { SyncedIssueRow } from "@track0/api/synced-issue";
import { toIssue } from "@track0/api/synced-issue";
import { queries } from "@track0/zero";
import { useEffect, useMemo } from "react";

import type { Issue, WorkflowState } from "@/lib/types";

/*
 * Issues read from Zero's copy in the browser, shaped like the API's
 * issue list (see toIssue), so the list, board and rows don't care where
 * they came from.
 */

function toIssues(rows: readonly SyncedIssueRow[]) {
  const now = new Date();
  const issues: Issue[] = [];
  for (const row of rows) {
    const issue = toIssue(row, now);
    if (issue) {
      issues.push(issue);
    }
  }
  return issues;
}

/** A team's issues from Zero; undefined until the first sync answers. */
export function useSyncedTeamIssues(workspaceId: string, teamId: string) {
  const [rows, result] = useQuery(queries.issues.team({ workspaceId, teamId }));
  const issues = useMemo(() => toIssues(rows), [rows]);
  return rows.length === 0 && result.type === "unknown" ? undefined : issues;
}

/** Your assigned issues from Zero; undefined until the first sync answers. */
export function useSyncedMyIssues(workspaceId: string) {
  const [rows, result] = useQuery(queries.issues.mine({ workspaceId }));
  const issues = useMemo(() => toIssues(rows), [rows]);
  return rows.length === 0 && result.type === "unknown" ? undefined : issues;
}

/** An issue's sub-issues from Zero. */
export function useSyncedSubIssues(workspaceId: string, issueId: string) {
  const [rows] = useQuery(queries.issues.children({ workspaceId, issueId }));
  return useMemo(() => toIssues(rows), [rows]);
}

/**
 * One issue from Zero, by its team and number. Undefined while it isn't in
 * the browser, and always for archived issues, which don't sync.
 */
export function useSyncedIssue(
  workspaceId: string,
  teamId: string,
  number: number
): Issue | undefined {
  const [row] = useQuery(
    queries.issues.byNumber({ workspaceId, teamId, number })
  );
  return useMemo(() => (row ? toIssues([row])[0] : undefined), [row]);
}

/** One issue from Zero by id, and whether the server has answered yet. */
export function useSyncedIssueById(workspaceId: string, issueId: string) {
  const [row, result] = useQuery(queries.issues.byId({ workspaceId, issueId }));
  const issue = useMemo(() => (row ? toIssues([row])[0] : undefined), [row]);
  return { issue, settled: result.type !== "unknown" };
}

/** A team's workflow states from Zero, in board order. */
export function useSyncedTeamStates(
  workspaceId: string,
  teamId: string
): WorkflowState[] | undefined {
  const [teams, result] = useQuery(queries.teams.visible({ workspaceId }));
  return useMemo(() => {
    const team = teams.find((entry) => entry.id === teamId);
    if (!team) {
      return result.type === "unknown" ? undefined : [];
    }
    return team.states.map((state) => ({
      ...state,
      createdAt: new Date(state.createdAt),
      updatedAt: new Date(state.updatedAt),
    }));
  }, [teams, teamId, result.type]);
}

/**
 * Starts syncing every visible issue in the workspace in the background,
 * so moving between teams and filters never waits on the network.
 */
export function SyncPreload({ workspaceId }: { workspaceId: string }) {
  const zero = useZero();
  useEffect(() => {
    const issues = zero.preload(queries.issues.workspace({ workspaceId }));
    const teams = zero.preload(queries.teams.visible({ workspaceId }));
    return () => {
      issues.cleanup();
      teams.cleanup();
    };
  }, [zero, workspaceId]);
  return null;
}
