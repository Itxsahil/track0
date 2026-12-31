"use client";

import { useQuery } from "@tanstack/react-query";

import type { Cycle } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const dayFormats = new Map<string, Intl.DateTimeFormat>();

/** "Jan 4", on the team's clock. */
function formatDay(date: Date, timeZone: string) {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      timeZone,
    });
    dayFormats.set(timeZone, format);
  }
  return format.format(date);
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** "Cycle 7", or "Cycle 7 · Launch prep" when it has a name. */
export function cycleTitle(cycle: Pick<Cycle, "number" | "name">): string {
  return cycle.name
    ? `Cycle ${cycle.number} · ${cycle.name}`
    : `Cycle ${cycle.number}`;
}

/**
 * "Jan 4 – Jan 17", in the team's time zone, so the dates read the same
 * for everyone on the team. A cycle's end is exclusive (the instant it
 * closes), so the last day shown is the day before it.
 */
export function cycleDates(
  cycle: Pick<Cycle, "startsAt" | "endsAt">,
  timeZone: string
): string {
  const lastDay = new Date(cycle.endsAt.getTime() - 1);
  return `${formatDay(cycle.startsAt, timeZone)} – ${formatDay(lastDay, timeZone)}`;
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
