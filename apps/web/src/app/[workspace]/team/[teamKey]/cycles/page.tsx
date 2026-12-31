"use client";

import { midnightInZone } from "@track0/api/time-zone";
import { Button } from "@track0/ui/components/button";
import { RefreshCwIcon } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";

import { CycleDialog, CycleSettingsDialog } from "@/components/cycle-dialogs";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { ProgressBar } from "@/components/progress-bar";
import { TeamTabs } from "@/components/team-tabs";
import { earliestCycleDay } from "@/lib/cycle-plan";
import { cycleDates, cycleTitle, daysLeft, useTeamCycles } from "@/lib/cycles";
import type { Cycle } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

function statusNote(cycle: Cycle): string {
  switch (cycle.status) {
    case "current": {
      const days = daysLeft(cycle);
      return days === 1 ? "1 day left" : `${days} days left`;
    }
    case "ended":
      return "Closing now";
    case "completed":
      return cycle.rolledOverCount
        ? `${cycle.rolledOverCount} moved to the next cycle`
        : "Everything finished";
    default:
      return "Not started";
  }
}

function CycleRow({
  cycle,
  href,
  timeZone,
}: {
  cycle: Cycle;
  href: string;
  timeZone: string;
}) {
  return (
    <Link
      className="hover:bg-muted/50 grid grid-cols-[1fr_7rem] items-center gap-4 border-b px-4 py-3 text-sm sm:grid-cols-[1fr_9rem_12rem]"
      href={{ pathname: href }}
    >
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate font-medium">{cycleTitle(cycle)}</span>
        <span className="text-muted-foreground text-xs">
          {cycleDates(cycle, timeZone)}
        </span>
      </span>
      <span className="text-muted-foreground hidden text-xs sm:inline">
        {statusNote(cycle)}
      </span>
      <ProgressBar counts={cycle} />
    </Link>
  );
}

function Section({
  title,
  cycles,
  base,
  timeZone,
}: {
  title: string;
  cycles: Cycle[];
  base: string;
  timeZone: string;
}) {
  if (cycles.length === 0) {
    return null;
  }
  return (
    <section>
      <h2 className="bg-muted/40 text-muted-foreground flex h-9 items-center border-b px-4 text-xs font-medium">
        {title}
      </h2>
      {cycles.map((cycle) => (
        <CycleRow
          cycle={cycle}
          href={`${base}/${cycle.number}`}
          key={cycle.id}
          timeZone={timeZone}
        />
      ))}
    </section>
  );
}

export default function TeamCyclesPage() {
  const { teamKey } = useParams<{ teamKey: string }>();
  const { workspace, teams, ready } = useWorkspace();
  const team = teams.find((entry) => entry.key === teamKey.toUpperCase());
  const cycles = useTeamCycles(team?.id);

  if (!ready) {
    return <Loader />;
  }
  if (!team) {
    return (
      <p className="p-8 text-sm">There's no team with the key {teamKey}.</p>
    );
  }

  if (!cycles.data) {
    return <Loader />;
  }
  const all = cycles.data;
  const active = all.filter(
    (cycle) => cycle.status === "current" || cycle.status === "ended"
  );
  const upcoming = all.filter((cycle) => cycle.status === "upcoming");
  const completed = all
    .filter((cycle) => cycle.status === "completed")
    .reverse();
  const hasPlannedCycles = active.length + upcoming.length > 0;
  const lastEnd = all.at(-1)?.endsAt;
  // Right after the last cycle, and never before tomorrow.
  const tomorrow = midnightInZone(
    earliestCycleDay(team.timeZone),
    team.timeZone
  );
  const suggestedStart = lastEnd && lastEnd > tomorrow ? lastEnd : tomorrow;
  const base = `/${workspace.slug}/team/${team.key}/cycles`;

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={<TeamTabs active="cycles" team={team} />}>
        <CycleSettingsDialog hasPlannedCycles={hasPlannedCycles} team={team} />
        <CycleDialog suggestedStart={suggestedStart} team={team} />
      </PageHeader>
      {all.length === 0 ? (
        <div className="mx-auto grid max-w-sm justify-items-center gap-3 p-12 text-center text-sm">
          <RefreshCwIcon className="text-muted-foreground size-6" />
          <p className="font-medium">Work in cycles</p>
          <p className="text-muted-foreground text-xs">
            Cycles are short, repeating sprints. Turn them on and track0 plans
            them for you; when one ends, its unfinished issues move to the next.
          </p>
          <CycleSettingsDialog
            hasPlannedCycles={false}
            team={team}
            trigger={<Button size="sm">Turn on cycles</Button>}
            turnOn
          />
        </div>
      ) : null}
      <Section
        base={base}
        cycles={active}
        timeZone={team.timeZone}
        title="Current"
      />
      <Section
        base={base}
        cycles={upcoming}
        timeZone={team.timeZone}
        title="Upcoming"
      />
      <Section
        base={base}
        cycles={completed}
        timeZone={team.timeZone}
        title="Completed"
      />
    </div>
  );
}
