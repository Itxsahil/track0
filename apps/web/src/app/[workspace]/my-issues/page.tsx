"use client";

import { useQuery } from "@tanstack/react-query";
import { Suspense } from "react";

import { IssueFilterBar, useIssueFilters } from "@/components/issue-filters";
import { CategoryIssueList } from "@/components/issue-list";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

function MyIssues() {
  const { workspace, me } = useWorkspace();
  const { filters } = useIssueFilters(me.id);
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

  return (
    <div>
      <PageHeader title="My issues">
        <IssueFilterBar showAssignee={false} />
      </PageHeader>
      {issues.data ? <CategoryIssueList issues={issues.data} /> : <Loader />}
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
