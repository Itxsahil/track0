"use client";

import { useQuery } from "@tanstack/react-query";
import { Suspense, useMemo } from "react";

import type { IssueFilters } from "@/components/issue-filters";
import { IssueFilterBar, useIssueFilters } from "@/components/issue-filters";
import { CategoryIssueList } from "@/components/issue-list";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { useSyncedMyIssues } from "@/lib/synced-issues";
import { useWorkspace } from "@/lib/workspace";
import { useSyncEnabled } from "@/lib/zero";
import { orpc } from "@/utils/orpc";

/** From the API: with a TQL query, or without sync. */
function ApiMyIssues({ filters }: { filters: IssueFilters }) {
  const { workspace, me } = useWorkspace();
  const issues = useQuery(
    orpc.issues.list.queryOptions({
      input: {
        workspaceId: workspace.id,
        priority: filters.priority,
        labelId: filters.labelId,
        query: filters.query,
        assigneeId: me.id,
        limit: 1000,
      },
    })
  );
  return issues.data ? <CategoryIssueList issues={issues.data} /> : <Loader />;
}

/** From Zero's copy in the browser, filtered here. */
function SyncedMyIssues({ filters }: { filters: IssueFilters }) {
  const { workspace } = useWorkspace();
  const issues = useSyncedMyIssues(workspace.id);
  const { labelId, priority } = filters;
  const visible = useMemo(
    () =>
      issues?.filter(
        (issue) =>
          (labelId === undefined || issue.labelIds.includes(labelId)) &&
          (priority === undefined || issue.priority === priority)
      ),
    [issues, labelId, priority]
  );
  return visible ? <CategoryIssueList issues={visible} /> : <Loader />;
}

function MyIssues() {
  const { me } = useWorkspace();
  const { filters } = useIssueFilters(me.id);
  // A TQL query is compiled on the server, so it still goes to the API.
  const synced = useSyncEnabled() && !filters.query;

  return (
    <div>
      <PageHeader title="My issues">
        <IssueFilterBar showAssignee={false} />
      </PageHeader>
      {synced ? (
        <SyncedMyIssues filters={filters} />
      ) : (
        <ApiMyIssues filters={filters} />
      )}
    </div>
  );
}

export default function MyIssuesPage() {
  return (
    <Suspense fallback={<Loader />}>
      <MyIssues />
    </Suspense>
  );
}
