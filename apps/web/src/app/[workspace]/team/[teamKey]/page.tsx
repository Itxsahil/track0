"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { KanbanIcon, ListIcon, PlusIcon } from "lucide-react";
import { useParams } from "next/navigation";
import { Suspense, useMemo } from "react";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { IssueBoard } from "@/components/issue-board";
import type { IssueFilters } from "@/components/issue-filters";
import { IssueFilterBar, useIssueFilters } from "@/components/issue-filters";
import { TeamIssueList } from "@/components/issue-list";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { SaveViewButton } from "@/components/save-view-dialog";
import { TeamTabs } from "@/components/team-tabs";
import { useSyncedTeamIssues, useSyncedTeamStates } from "@/lib/synced-issues";
import type { Issue, WorkflowState } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { useSyncEnabled } from "@/lib/zero";
import { orpc } from "@/utils/orpc";

const TRIAGE_QUERY = /\bis:[^\s]*triage/iu;

function IssuesView({
  issues,
  states,
  view,
  sorted,
}: {
  issues: Issue[];
  states: WorkflowState[];
  view: "list" | "board";
  sorted: boolean;
}) {
  if (view === "board") {
    return (
      <div className="min-h-0 flex-1">
        <IssueBoard issues={issues} sorted={sorted} states={states} />
      </div>
    );
  }
  return <TeamIssueList issues={issues} sorted={sorted} states={states} />;
}

/** The team's issues from the API: with a TQL query, or without sync. */
function ApiIssues({
  teamId,
  filters,
  view,
  sorted,
}: {
  teamId: string;
  filters: IssueFilters;
  view: "list" | "board";
  sorted: boolean;
}) {
  const { workspace } = useWorkspace();
  const states = useTeamStates(teamId);
  const issues = useQuery(
    orpc.issues.list.queryOptions({
      input: {
        workspaceId: workspace.id,
        teamId,
        ...filters,
        // Waiting issues live on the Triage tab, unless the query asks.
        excludeTriage: !TRIAGE_QUERY.test(filters.query ?? ""),
        limit: 1000,
      },
    })
  );
  if (!(issues.data && states.data)) {
    return <Loader />;
  }
  return (
    <IssuesView
      issues={issues.data}
      sorted={sorted}
      states={states.data}
      view={view}
    />
  );
}

/**
 * The team's issues from Zero's copy in the browser. Filters apply here,
 * so changing them never waits on the network.
 */
function SyncedIssues({
  teamId,
  filters,
  view,
}: {
  teamId: string;
  filters: IssueFilters;
  view: "list" | "board";
}) {
  const { workspace } = useWorkspace();
  const issues = useSyncedTeamIssues(workspace.id, teamId);
  const states = useSyncedTeamStates(workspace.id, teamId);
  const { assigneeId, labelId, priority } = filters;
  const visible = useMemo(
    () =>
      issues?.filter(
        (issue) =>
          !issue.inTriage &&
          (assigneeId === undefined || issue.assigneeId === assigneeId) &&
          (labelId === undefined || issue.labelIds.includes(labelId)) &&
          (priority === undefined || issue.priority === priority)
      ),
    [issues, assigneeId, labelId, priority]
  );
  if (!(visible && states)) {
    return <Loader />;
  }
  return (
    <IssuesView issues={visible} sorted={false} states={states} view={view} />
  );
}

function TeamIssues() {
  const { teamKey } = useParams<{ teamKey: string }>();
  const { teams, me, ready } = useWorkspace();
  const team = teams.find((entry) => entry.key === teamKey.toUpperCase());
  const { filters, view, set, active, sorted } = useIssueFilters(me.id);
  const { open } = useCreateIssue();
  // A TQL query is compiled on the server, so it still goes to the API.
  const synced = useSyncEnabled() && !filters.query;

  if (!ready) {
    return <Loader />;
  }
  if (!team) {
    return (
      <p className="p-8 text-sm">There's no team with the key {teamKey}.</p>
    );
  }

  return (
    <div
      className={
        view === "board" ? "flex h-full flex-col" : "flex min-h-full flex-col"
      }
    >
      <PageHeader title={<TeamTabs active="issues" team={team} />}>
        <IssueFilterBar teamId={team.id} />
        {active || view === "board" ? (
          <SaveViewButton teamId={team.id} />
        ) : null}
        <div className="bg-muted ml-2 hidden gap-0.5 rounded-lg p-0.5 md:flex">
          <Button
            aria-label="List view"
            aria-pressed={view === "list"}
            className={
              view === "list"
                ? "bg-background ring-border/60 hover:bg-background shadow-xs ring-1"
                : undefined
            }
            onClick={() => set("view", null)}
            size="icon-sm"
            variant="ghost"
          >
            <ListIcon />
          </Button>
          <Button
            aria-label="Board view"
            aria-pressed={view === "board"}
            className={
              view === "board"
                ? "bg-background ring-border/60 hover:bg-background shadow-xs ring-1"
                : undefined
            }
            onClick={() => set("view", "board")}
            size="icon-sm"
            variant="ghost"
          >
            <KanbanIcon />
          </Button>
        </div>
        <Button
          className="ml-2"
          onClick={() => open({ teamId: team.id })}
          size="sm"
        >
          <PlusIcon /> New issue
        </Button>
      </PageHeader>
      {synced ? (
        <SyncedIssues filters={filters} teamId={team.id} view={view} />
      ) : (
        <ApiIssues
          filters={filters}
          sorted={sorted}
          teamId={team.id}
          view={view}
        />
      )}
    </div>
  );
}

export default function TeamIssuesPage() {
  return (
    <Suspense fallback={<Loader />}>
      <TeamIssues />
    </Suspense>
  );
}
