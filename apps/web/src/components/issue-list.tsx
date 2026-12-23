"use client";

import { Button } from "@track0/ui/components/button";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { IssueRow } from "@/components/issue-row";
import { CATEGORY_COLORS, StateIcon } from "@/lib/issue-meta";
import { groupByState } from "@/lib/issue-order";
import type { Issue, WorkflowState } from "@/lib/types";

interface Group {
  icon: React.ReactNode;
  issues: Issue[];
  key: string;
  /** Set for a team's own state, so "+" can create issues in it. */
  state?: WorkflowState;
  title: string;
}

function GroupSection({ group }: { group: Group }) {
  const [collapsed, setCollapsed] = useState(false);
  const { open } = useCreateIssue();
  return (
    <section>
      <div className="bg-muted/60 sticky top-[var(--page-header-height,3.5rem)] z-[15] flex h-9 items-center gap-2 border-b px-4 text-[13px] backdrop-blur-sm md:px-6">
        <button
          aria-expanded={!collapsed}
          className="flex items-center gap-2"
          onClick={() => setCollapsed(!collapsed)}
          type="button"
        >
          <ChevronDownIcon
            className={`size-3.5 transition-transform ${collapsed ? "-rotate-90" : ""}`}
          />
          {group.icon}
          <span className="font-medium">{group.title}</span>
          <span className="text-muted-foreground tabular-nums">
            {group.issues.length}
          </span>
        </button>
        {group.state ? (
          <Button
            aria-label={`New issue in ${group.title}`}
            className="ml-auto"
            onClick={() =>
              open({ teamId: group.state?.teamId, stateId: group.state?.id })
            }
            size="icon-xs"
            variant="ghost"
          >
            <PlusIcon />
          </Button>
        ) : null}
      </div>
      {collapsed
        ? null
        : group.issues.map((issue) => (
            <IssueRow issue={issue} key={issue.id} />
          ))}
    </section>
  );
}

/** A team's issues, one section per workflow state (empty ones hidden). */
export function TeamIssueList({
  issues,
  states,
  sorted = false,
}: {
  issues: Issue[];
  states: WorkflowState[];
  /** The query sorts them (sort:), so keep the server's order. */
  sorted?: boolean;
}) {
  const grouped = groupByState(issues, sorted);
  const groups: Group[] = states
    .map((state) => ({
      key: state.id,
      title: state.name,
      icon: <StateIcon category={state.category} color={state.color} />,
      issues: grouped.get(state.id) ?? [],
      state,
    }))
    .filter((group) => group.issues.length > 0);

  return <GroupedList groups={groups} />;
}

const CATEGORY_ORDER: { category: WorkflowState["category"]; title: string }[] =
  [
    { category: "started", title: "In progress" },
    { category: "unstarted", title: "Todo" },
    { category: "backlog", title: "Backlog" },
    { category: "completed", title: "Done" },
    { category: "canceled", title: "Canceled" },
  ];

/** Issues from any team, grouped by state category (My issues). */
export function CategoryIssueList({ issues }: { issues: Issue[] }) {
  const groups: Group[] = CATEGORY_ORDER.map(({ category, title }) => ({
    key: category,
    title,
    icon: <StateIcon category={category} color={CATEGORY_COLORS[category]} />,
    issues: issues.filter((issue) => issue.stateCategory === category),
  })).filter((group) => group.issues.length > 0);

  return <GroupedList groups={groups} />;
}

function GroupedList({ groups }: { groups: Group[] }) {
  if (groups.length === 0) {
    return (
      <p className="text-muted-foreground p-8 text-center text-sm">
        No issues here. Press <kbd className="font-mono">C</kbd> to create one.
      </p>
    );
  }
  return (
    <div>
      {groups.map((group) => (
        <GroupSection group={group} key={group.key} />
      ))}
    </div>
  );
}
