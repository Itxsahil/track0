"use client";

import { useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { KanbanIcon, ListIcon, PlusIcon } from "lucide-react";
import { useParams } from "next/navigation";
import { Suspense } from "react";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { IssueBoard } from "@/components/issue-board";
import { IssueFilterBar, useIssueFilters } from "@/components/issue-filters";
import { TeamIssueList } from "@/components/issue-list";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { SaveViewButton } from "@/components/save-view-dialog";
import { TeamTabs } from "@/components/team-tabs";
import type { Issue, WorkflowState } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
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

function TeamIssues() {
  const { teamKey } = useParams<{ teamKey: string }>();
  const { workspace, teams, me, ready } = useWorkspace();
  const team = teams.find((entry) => entry.key === teamKey.toUpperCase());
  const { filters, view, set, active, sorted } = useIssueFilters(me.id);
  const { open } = useCreateIssue();
  const states = useTeamStates(team?.id);
  const issues = useQuery({
    ...orpc.issues.list.queryOptions({
      input: {
        workspaceId: workspace.id,
        teamId: team?.id,
        ...filters,
        // Waiting issues live on the Triage tab, unless the query asks.
        excludeTriage: !TRIAGE_QUERY.test(filters.query ?? ""),
        limit: 1000,
      },
    }),
    enabled: Boolean(team),
  });

  if (!ready) {
    return <Loader />;
  }
  if (!team) {
    return (
      <p className="p-8 text-sm">There's no team with the key {teamKey}.</p>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={<TeamTabs active="issues" team={team} />}>
        <IssueFilterBar teamId={team.id} />
        {active || view === "board" ? (
          <SaveViewButton teamId={team.id} />
        ) : null}
        <div className="bg-muted ml-2 flex gap-0.5 rounded-lg p-0.5">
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
      {issues.data && states.data ? (
        <IssuesView
          issues={issues.data}
          sorted={sorted}
          states={states.data}
          view={view}
        />
      ) : (
        <Loader />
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
