"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@track0/ui/components/dialog";
import { ChartLineIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { CycleBurndown } from "@/components/cycle-burndown";
import { CycleDialog } from "@/components/cycle-dialogs";
import { IssueFilterBar, useIssueFilters } from "@/components/issue-filters";
import { TeamIssueList } from "@/components/issue-list";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { ProgressBar } from "@/components/progress-bar";
import { cycleDates, cycleTitle, daysLeft, useTeamCycles } from "@/lib/cycles";
import type { Cycle, Team } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

function DeleteCycleButton({ cycle, team }: { cycle: Cycle; team: Team }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      client.cycles.delete({ workspaceId: workspace.id, cycleId: cycle.id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.cycles.key() });
      queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
      router.push(`/${workspace.slug}/team/${team.key}/cycles`);
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button aria-label="Delete cycle" size="icon-sm" variant="ghost" />
        }
      >
        <Trash2Icon />
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogTitle>Delete {cycleTitle(cycle)}?</DialogTitle>
        <DialogDescription>
          Its {cycle.issueCount === 1 ? "issue" : `${cycle.issueCount} issues`}{" "}
          stay in the team but leave the cycle.
        </DialogDescription>
        <DialogFooter>
          <Button onClick={() => setOpen(false)} variant="ghost">
            Keep it
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
            variant="destructive"
          >
            Delete cycle
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function statusText(cycle: Cycle): string {
  switch (cycle.status) {
    case "current":
      return `Current · ${daysLeft(cycle)} days left`;
    case "ended":
      return "Ended · closing now";
    case "completed":
      return cycle.rolledOverCount
        ? `Completed · ${cycle.rolledOverCount} issues moved on`
        : "Completed";
    default:
      return "Upcoming";
  }
}

function CycleIssues({ cycle, team }: { cycle: Cycle; team: Team }) {
  const { workspace, me } = useWorkspace();
  const { filters, sorted } = useIssueFilters(me.id);
  const states = useTeamStates(team.id);
  const issues = useQuery(
    orpc.issues.list.queryOptions({
      input: {
        workspaceId: workspace.id,
        teamId: team.id,
        cycleId: cycle.id,
        ...filters,
        limit: 1000,
      },
    })
  );
  if (!(issues.data && states.data)) {
    return <Loader />;
  }
  return (
    <TeamIssueList issues={issues.data} sorted={sorted} states={states.data} />
  );
}

function CycleDetail() {
  const { teamKey, number } = useParams<{ teamKey: string; number: string }>();
  const { workspace, teams, ready } = useWorkspace();
  const { open } = useCreateIssue();
  const team = teams.find((entry) => entry.key === teamKey.toUpperCase());
  const cycles = useTeamCycles(team?.id);
  const cycle = cycles.data?.find((entry) => String(entry.number) === number);
  const [showChart, setShowChart] = useState(true);

  if (!ready || cycles.isPending) {
    return <Loader />;
  }
  if (!(team && cycle)) {
    return <p className="p-8 text-sm">This cycle wasn't found.</p>;
  }
  const closed = cycle.status === "completed";
  const started = cycle.status !== "upcoming";

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title={
          <span className="flex items-center gap-1">
            <Link
              className="text-muted-foreground hover:text-foreground"
              href={{
                pathname: `/${workspace.slug}/team/${team.key}/cycles`,
              }}
            >
              {team.name} cycles
            </Link>
            <span className="text-muted-foreground">›</span>
            {cycleTitle(cycle)}
          </span>
        }
      >
        <IssueFilterBar teamId={team.id} />
        <CycleDialog
          cycle={cycle}
          suggestedStart={cycle.startsAt}
          team={team}
          trigger={
            <Button aria-label="Edit cycle" size="icon-sm" variant="ghost">
              <PencilIcon />
            </Button>
          }
        />
        {closed ? null : <DeleteCycleButton cycle={cycle} team={team} />}
        {closed ? null : (
          <Button
            className="ml-2"
            onClick={() => open({ teamId: team.id, cycleId: cycle.id })}
            size="sm"
          >
            <PlusIcon /> New issue
          </Button>
        )}
      </PageHeader>
      <div className="grid grid-cols-1 items-center gap-3 border-b px-4 py-3 text-xs sm:grid-cols-[1fr_17rem] sm:gap-6">
        <div className="grid gap-0.5">
          <span>{cycleDates(cycle, team.timeZone)}</span>
          <span className="text-muted-foreground">{statusText(cycle)}</span>
        </div>
        <div className="flex items-center gap-2">
          <ProgressBar counts={cycle} />
          {started ? (
            <Button
              aria-label={showChart ? "Hide burndown" : "Show burndown"}
              aria-pressed={showChart}
              onClick={() => setShowChart((value) => !value)}
              size="icon-sm"
              variant={showChart ? "secondary" : "ghost"}
            >
              <ChartLineIcon />
            </Button>
          ) : null}
        </div>
      </div>
      {started && showChart ? (
        <div className="border-b p-4">
          <CycleBurndown cycle={cycle} />
        </div>
      ) : null}
      <CycleIssues cycle={cycle} team={team} />
    </div>
  );
}

export default function CyclePage() {
  return (
    <Suspense fallback={<Loader />}>
      <CycleDetail />
    </Suspense>
  );
}
