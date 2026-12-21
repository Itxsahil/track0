"use client";

import { useQuery } from "@tanstack/react-query";
import { cn } from "@track0/ui/lib/utils";
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CirclePauseIcon,
  CircleXIcon,
} from "lucide-react";

import type { ProjectStatus } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

/** Statuses in the order people move through them. */
export const PROJECT_STATUSES: { value: ProjectStatus; label: string }[] = [
  { value: "backlog", label: "Backlog" },
  { value: "planned", label: "Planned" },
  { value: "started", label: "In progress" },
  { value: "paused", label: "Paused" },
  { value: "completed", label: "Completed" },
  { value: "canceled", label: "Canceled" },
];

export function projectStatusLabel(status: ProjectStatus): string {
  return (
    PROJECT_STATUSES.find((entry) => entry.value === status)?.label ?? status
  );
}

export function ProjectStatusIcon({
  status,
  className,
}: {
  status: ProjectStatus;
  className?: string;
}) {
  const base = cn("size-4 shrink-0", className);
  switch (status) {
    case "backlog":
      return <CircleDashedIcon className={cn(base, "text-muted-foreground")} />;
    case "planned":
      return <CircleIcon className={base} />;
    case "started":
      return <CircleDotIcon className={cn(base, "text-amber-500")} />;
    case "paused":
      return <CirclePauseIcon className={cn(base, "text-muted-foreground")} />;
    case "completed":
      return <CircleCheckIcon className={cn(base, "text-primary")} />;
    case "canceled":
      return <CircleXIcon className={cn(base, "text-muted-foreground")} />;
    default:
      return <CircleIcon className={base} />;
  }
}

/** Every project in the workspace, soonest target date first. */
export function useProjects() {
  const { workspace } = useWorkspace();
  return useQuery(
    orpc.projects.list.queryOptions({ input: { workspaceId: workspace.id } })
  );
}

export function useProject(projectId: string | null | undefined) {
  const { workspace } = useWorkspace();
  return useQuery({
    ...orpc.projects.get.queryOptions({
      input: { workspaceId: workspace.id, projectId: projectId ?? "" },
    }),
    enabled: Boolean(projectId),
  });
}

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** "Mar 1, 2027" for a YYYY-MM-DD date (a calendar day, no time zone). */
export function formatDay(value: string | null): string {
  return value ? DAY_FORMAT.format(new Date(`${value}T00:00:00Z`)) : "";
}
