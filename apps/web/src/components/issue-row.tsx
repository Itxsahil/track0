"use client";

import { cn } from "@track0/ui/lib/utils";
import Link from "next/link";
import {
  AssigneePicker,
  LabelChips,
  PriorityPicker,
  StatePicker,
} from "@/components/issue-pickers";
import { SlaBadge } from "@/components/sla-badge";
import { useUpdateIssue } from "@/lib/issue-mutations";
import { usePrefetchIssue } from "@/lib/prefetch-issue";
import type { Issue } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

/** Issue title as a link whose click area covers its whole row or card. */
export function IssueLink({
  issue,
  className,
}: {
  issue: Issue;
  className?: string;
}) {
  const { workspace } = useWorkspace();
  const prefetch = usePrefetchIssue(issue);
  return (
    <Link
      {...prefetch}
      className={cn(
        "truncate after:absolute after:inset-0 after:content-[''] focus-visible:outline-none",
        className
      )}
      href={{ pathname: `/${workspace.slug}/issue/${issue.identifier}` }}
    >
      {issue.title}
    </Link>
  );
}

export function SubIssueProgress({ issue }: { issue: Issue }) {
  if (issue.subIssueCount === 0) {
    return null;
  }
  return (
    <span
      className="text-muted-foreground ring-border inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium tabular-nums ring-1"
      title="Sub-issues done"
    >
      {issue.subIssueDoneCount}/{issue.subIssueCount}
    </span>
  );
}

/** Shown while unfinished issues block this one. */
export function BlockedBadge({ issue }: { issue: Issue }) {
  if (issue.blockedByCount === 0) {
    return null;
  }
  return (
    <span
      className="inline-flex h-5 items-center rounded-full bg-orange-500/10 px-2 text-[11px] font-medium text-orange-700 ring-1 ring-orange-500/30 dark:text-orange-400"
      title={`Blocked by ${issue.blockedByCount} open ${issue.blockedByCount === 1 ? "issue" : "issues"}`}
    >
      Blocked
    </span>
  );
}

export function IssueRow({ issue }: { issue: Issue }) {
  const update = useUpdateIssue();
  return (
    <div className="group hover:bg-muted/60 focus-within:bg-muted/60 relative flex h-10 items-center gap-2.5 border-b px-4 text-sm transition-colors md:px-6">
      {/* Pickers sit above the row-wide link so they stay clickable. */}
      <div className="relative z-10 flex items-center gap-1">
        <PriorityPicker
          onChange={(priority) =>
            update.mutate({ input: { issueId: issue.id, priority } })
          }
          priority={issue.priority}
        />
        <span className="text-muted-foreground w-14 shrink-0 text-xs font-medium tabular-nums sm:w-16">
          {issue.identifier}
        </span>
        <StatePicker
          category={issue.stateCategory}
          onChange={(state) =>
            update.mutate({
              input: { issueId: issue.id, stateId: state.id },
              optimistic: {
                stateName: state.name,
                stateCategory: state.category,
              },
            })
          }
          stateId={issue.stateId}
          stateName={issue.stateName}
          teamId={issue.teamId}
        />
      </div>
      <IssueLink className="min-w-0 flex-1 font-medium" issue={issue} />
      <div className="relative z-10 flex shrink-0 items-center gap-1.5">
        {/* Narrow screens keep the title readable and drop the extras. */}
        <span className="hidden items-center gap-1.5 md:flex">
          <SlaBadge issue={issue} />
          <BlockedBadge issue={issue} />
          <SubIssueProgress issue={issue} />
        </span>
        <span className="hidden items-center gap-1.5 lg:flex">
          <LabelChips labelIds={issue.labelIds} />
        </span>
        <span className="text-muted-foreground hidden w-12 text-right text-xs tabular-nums sm:inline">
          {DATE_FORMAT.format(issue.createdAt)}
        </span>
        <AssigneePicker
          assigneeId={issue.assigneeId}
          onChange={(assigneeId) =>
            update.mutate({ input: { issueId: issue.id, assigneeId } })
          }
        />
      </div>
    </div>
  );
}
