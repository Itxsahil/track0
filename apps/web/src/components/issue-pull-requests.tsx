"use client";

import { useQuery } from "@tanstack/react-query";
import { cn } from "@track0/ui/lib/utils";
import {
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
} from "lucide-react";

import type { Issue } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const STATE_LOOK = {
  open: { Icon: GitPullRequestIcon, label: "Open", color: "text-green-600" },
  draft: {
    Icon: GitPullRequestDraftIcon,
    label: "Draft",
    color: "text-muted-foreground",
  },
  closed: {
    Icon: GitPullRequestClosedIcon,
    label: "Closed",
    color: "text-red-600",
  },
  merged: { Icon: GitMergeIcon, label: "Merged", color: "text-purple-600" },
} as const;

/** Pull requests GitHub linked to this issue; hidden when there are none. */
export function IssuePullRequests({ issue }: { issue: Issue }) {
  const { workspace } = useWorkspace();
  const links = useQuery(
    orpc.issues.pullRequests.queryOptions({
      input: { workspaceId: workspace.id, issueId: issue.id },
    })
  );
  if (!links.data?.length) {
    return null;
  }
  return (
    <section className="grid gap-2">
      <h2 className="text-sm font-medium">Pull requests</h2>
      <ul className="grid gap-1">
        {links.data.map((link) => {
          const look = STATE_LOOK[link.state];
          return (
            <li className="flex items-center gap-2 text-sm" key={link.id}>
              <look.Icon
                aria-label={look.label}
                className={cn("size-4 shrink-0", look.color)}
              />
              <a
                className="min-w-0 truncate hover:underline"
                href={link.url}
                rel="noopener noreferrer"
                target="_blank"
              >
                {link.title}
              </a>
              <span className="text-muted-foreground ml-auto shrink-0 font-mono text-xs">
                {link.repository}#{link.number}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
