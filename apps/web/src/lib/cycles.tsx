"use client";

import { useQuery } from "@tanstack/react-query";

import type { Cycle } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Cycle 7", or "Cycle 7 · Launch prep" when it has a name. */
export function cycleTitle(cycle: Pick<Cycle, "number" | "name">): string {
  return cycle.name
    ? `Cycle ${cycle.number} · ${cycle.name}`
    : `Cycle ${cycle.number}`;
}

/**
 * "Jan 4 – Jan 17". A cycle's end is exclusive (the instant it closes), so
 * the last day shown is the day before it.
 */
export function cycleDates(cycle: Pick<Cycle, "startsAt" | "endsAt">): string {
  const lastDay = new Date(cycle.endsAt.getTime() - 1);
  return `${DAY_FORMAT.format(cycle.startsAt)} – ${DAY_FORMAT.format(lastDay)}`;
}

/** Whole days left until a current cycle closes. */
export function daysLeft(cycle: Pick<Cycle, "endsAt">, now = new Date()) {
  return Math.max(
    0,
    Math.ceil((cycle.endsAt.getTime() - now.getTime()) / DAY_MS)
  );
}

/** A team's cycles, oldest first. */
export function useTeamCycles(teamId: string | undefined) {
  const { workspace } = useWorkspace();
  return useQuery({
    ...orpc.cycles.list.queryOptions({
      input: { workspaceId: workspace.id, teamId: teamId ?? "" },
    }),
    enabled: Boolean(teamId),
  });
}

/** Local midnight of a YYYY-MM-DD date input, as an instant. */
export function startOfLocalDay(value: string): Date {
  const [year = 0, month = 1, day = 1] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

/** YYYY-MM-DD for a date input, in local time. */
export function toDateInput(date: Date): string {
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Completed share of a cycle's issues, 0 to 1. */
export function cycleProgress(
  cycle: Pick<Cycle, "issueCount" | "completedCount">
) {
  return cycle.issueCount === 0 ? 0 : cycle.completedCount / cycle.issueCount;
}
