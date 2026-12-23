"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@track0/ui/components/dialog";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { PlusIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { DatePicker } from "@/components/date-picker";
import { startOfLocalDay, toDateInput } from "@/lib/cycles";
import type { Cycle, Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DURATIONS = [1, 2, 3, 4, 6, 8] as const;
const UPCOMING = [0, 1, 2, 3, 4, 5, 6] as const;

const selectClass =
  "border-input dark:bg-input/30 h-8 w-full border bg-transparent px-2 text-xs";

function useRefreshCycles() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: orpc.cycles.key() });
    queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
  };
}

function CycleSettingsForm({
  team,
  hasPlannedCycles,
  onDone,
}: {
  team: Team;
  hasPlannedCycles: boolean;
  onDone: () => void;
}) {
  const { workspace } = useWorkspace();
  const refresh = useRefreshCycles();
  const [enabled, setEnabled] = useState(team.cyclesEnabled);
  const [weeks, setWeeks] = useState(team.cycleDurationWeeks);
  const [upcoming, setUpcoming] = useState(team.upcomingCycleCount);
  const [firstStart, setFirstStart] = useState(toDateInput(new Date()));
  const askFirstStart = enabled && !team.cyclesEnabled && !hasPlannedCycles;

  const save = useMutation({
    mutationFn: () =>
      client.teams.updateCycleSettings({
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: enabled,
        cycleDurationWeeks: weeks,
        upcomingCycleCount: upcoming,
        firstCycleStartsAt: askFirstStart
          ? startOfLocalDay(firstStart)
          : undefined,
      }),
    onSuccess: () => {
      refresh();
      onDone();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <DialogTitle>Cycles for {team.name}</DialogTitle>
      <Label className="flex items-start gap-2 text-xs font-normal">
        <Checkbox
          checked={enabled}
          onCheckedChange={(checked) => setEnabled(checked)}
        />
        <span>
          Plan cycles automatically. When a cycle ends, its unfinished issues
          move to the next one.
        </span>
      </Label>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="cycle-weeks">Length</Label>
          <select
            className={selectClass}
            id="cycle-weeks"
            onChange={(event) => setWeeks(Number(event.target.value))}
            value={weeks}
          >
            {DURATIONS.map((value) => (
              <option key={value} value={value}>
                {value === 1 ? "1 week" : `${value} weeks`}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cycle-upcoming">Plan ahead</Label>
          <select
            className={selectClass}
            id="cycle-upcoming"
            onChange={(event) => setUpcoming(Number(event.target.value))}
            value={upcoming}
          >
            {UPCOMING.map((value) => (
              <option key={value} value={value}>
                {value === 1 ? "1 cycle" : `${value} cycles`}
              </option>
            ))}
          </select>
        </div>
      </div>
      {askFirstStart ? (
        <div className="grid gap-1.5">
          <Label htmlFor="cycle-first-start">First cycle starts</Label>
          <DatePicker
            clearable={false}
            id="cycle-first-start"
            onChange={(next) => setFirstStart(next ?? "")}
            placeholder="Pick a day"
            value={firstStart}
            variant="outline"
          />
          <p className="text-muted-foreground text-[11px]">
            Later cycles start on the same weekday.
          </p>
        </div>
      ) : null}
      <DialogFooter>
        <Button disabled={save.isPending} type="submit">
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Turns automatic cycles on or off and sets their length. */
export function CycleSettingsDialog({
  team,
  hasPlannedCycles,
  trigger,
}: {
  team: Team;
  hasPlannedCycles: boolean;
  trigger?: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          trigger ?? (
            <Button size="sm" variant="ghost">
              <Settings2Icon /> Settings
            </Button>
          )
        }
      />
      <DialogContent className="max-w-sm">
        {/* Remounts on open, so the form starts from the saved settings. */}
        {open ? (
          <CycleSettingsForm
            hasPlannedCycles={hasPlannedCycles}
            onDone={() => setOpen(false)}
            team={team}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CycleForm({
  team,
  cycle,
  suggestedStart,
  onDone,
}: {
  team: Team;
  cycle?: Cycle;
  suggestedStart: Date;
  onDone: () => void;
}) {
  const { workspace } = useWorkspace();
  const refresh = useRefreshCycles();
  const lastDay = (closesAt: Date) => new Date(closesAt.getTime() - 1);
  const [name, setName] = useState(cycle?.name ?? "");
  const [start, setStart] = useState(
    toDateInput(cycle?.startsAt ?? suggestedStart)
  );
  const [end, setEnd] = useState(
    toDateInput(
      cycle
        ? lastDay(cycle.endsAt)
        : lastDay(
            new Date(
              suggestedStart.getTime() + team.cycleDurationWeeks * WEEK_MS
            )
          )
    )
  );
  const startsAt = startOfLocalDay(start);
  // The last day is inclusive in the form; the cycle closes the next midnight.
  const endsAt = startOfLocalDay(end);
  endsAt.setDate(endsAt.getDate() + 1);
  const valid = Boolean(start && end) && endsAt > startsAt;
  const datesLocked = Boolean(cycle?.completedAt);

  const save = useMutation({
    mutationFn: () => {
      const fields = { name: name.trim() || null };
      if (cycle) {
        return client.cycles.update({
          workspaceId: workspace.id,
          cycleId: cycle.id,
          ...fields,
          ...(datesLocked ? {} : { startsAt, endsAt }),
        });
      }
      return client.cycles.create({
        workspaceId: workspace.id,
        teamId: team.id,
        ...fields,
        startsAt,
        endsAt,
      });
    },
    onSuccess: () => {
      refresh();
      onDone();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          save.mutate();
        }
      }}
    >
      <DialogTitle>
        {cycle ? `Edit Cycle ${cycle.number}` : "New cycle"}
      </DialogTitle>
      <div className="grid gap-1.5">
        <Label htmlFor="cycle-name">Name (optional)</Label>
        <Input
          autoFocus
          id="cycle-name"
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          placeholder="Launch prep"
          value={name}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="cycle-start">First day</Label>
          <DatePicker
            clearable={false}
            disabled={datesLocked}
            id="cycle-start"
            onChange={(next) => setStart(next ?? "")}
            placeholder="Pick a day"
            value={start}
            variant="outline"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cycle-end">Last day</Label>
          <DatePicker
            clearable={false}
            disabled={datesLocked}
            id="cycle-end"
            onChange={(next) => setEnd(next ?? "")}
            placeholder="Pick a day"
            value={end}
            variant="outline"
          />
        </div>
      </div>
      <DialogFooter>
        <Button disabled={!valid || save.isPending} type="submit">
          {cycle ? "Save" : "Create cycle"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Creates a cycle, or edits one when `cycle` is given. */
export function CycleDialog({
  team,
  cycle,
  suggestedStart,
  trigger,
}: {
  team: Team;
  cycle?: Cycle;
  suggestedStart: Date;
  trigger?: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          trigger ?? (
            <Button size="sm">
              <PlusIcon /> New cycle
            </Button>
          )
        }
      />
      <DialogContent className="max-w-sm">
        {open ? (
          <CycleForm
            cycle={cycle}
            onDone={() => setOpen(false)}
            suggestedStart={suggestedStart}
            team={team}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
