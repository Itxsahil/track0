"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  addDays,
  addDaysInZone,
  dayInZone,
  midnightInZone,
} from "@track0/api/time-zone";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@track0/ui/components/dialog";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { Switch } from "@track0/ui/components/switch";
import { cn } from "@track0/ui/lib/utils";
import { PlusIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DatePicker } from "@/components/date-picker";
import {
  browserTimeZone,
  earliestCycleDay,
  plannedCycles,
} from "@/lib/cycle-plan";
import { cycleDates } from "@/lib/cycles";
import type { Cycle, Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const DURATIONS = [1, 2, 3, 4, 6, 8] as const;
const UPCOMING = [0, 1, 2, 3, 4, 5, 6] as const;

function useRefreshCycles() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: orpc.cycles.key() });
    queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
  };
}

const weeksLabel = (weeks: number) =>
  weeks === 1 ? "1 week" : `${weeks} weeks`;

/** One choice out of a few numbers, shown side by side. */
function NumberChoice({
  legend,
  hint,
  name,
  options,
  value,
  optionLabel,
  onChange,
}: {
  legend: string;
  hint: string;
  name: string;
  options: readonly number[];
  value: number;
  /** What a screen reader says for an option, such as "2 weeks". */
  optionLabel: (option: number) => string;
  onChange: (value: number) => void;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 flex w-full items-baseline justify-between gap-3">
        <span className="font-medium">{legend}</span>
        <span className="text-muted-foreground text-xs">{hint}</span>
      </legend>
      <div className="bg-muted flex gap-0.5 rounded-lg p-0.5">
        {options.map((option) => (
          <label
            className="text-muted-foreground hover:text-foreground has-checked:bg-background has-checked:text-foreground has-checked:ring-border/60 has-focus-visible:ring-ring/50 flex h-8 flex-1 cursor-pointer items-center justify-center rounded-md text-sm tabular-nums transition-colors has-checked:shadow-xs has-checked:ring-1 has-focus-visible:ring-3"
            key={option}
          >
            <input
              aria-label={optionLabel(option)}
              checked={option === value}
              className="sr-only"
              name={name}
              onChange={() => onChange(option)}
              type="radio"
              value={option}
            />
            {option}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The cycles that saving will make, so there's no guessing at the dates. */
function CyclePlanPreview({
  firstStart,
  weeks,
  upcoming,
  timeZone,
}: {
  firstStart: Date;
  weeks: number;
  upcoming: number;
  timeZone: string;
}) {
  return (
    <div className="grid gap-2">
      <p className="font-medium">What you'll get</p>
      <ol className="divide-border/60 max-h-44 divide-y overflow-y-auto rounded-lg border text-xs">
        {plannedCycles(firstStart, weeks, upcoming, timeZone).map(
          (cycle, index) => (
            <li
              className="flex items-center justify-between gap-3 px-3 py-2"
              key={cycle.startsAt.getTime()}
            >
              <span className="flex items-center gap-2">
                <span
                  aria-hidden
                  className={cn(
                    "size-1.5 rounded-full",
                    index === 0 ? "bg-brand" : "bg-muted-foreground/40"
                  )}
                />
                {index === 0 ? "First cycle" : "Then"}
              </span>
              <span className="text-muted-foreground tabular-nums">
                {cycleDates(cycle, timeZone)}
              </span>
            </li>
          )
        )}
      </ol>
    </div>
  );
}

/** Every time zone this browser knows, for the team's setting. */
const TIME_ZONES: readonly string[] = Intl.supportedValuesOf("timeZone");

/**
 * The team's time zone. Its cycles start and end at midnight there, and
 * their dates read the same for everyone on the team.
 */
function TimeZoneField({
  value,
  onChange,
}: {
  value: string;
  onChange: (zone: string) => void;
}) {
  const mine = browserTimeZone();
  const zones = TIME_ZONES.includes(value)
    ? TIME_ZONES
    : [value, ...TIME_ZONES];
  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <Label htmlFor="cycle-time-zone">Time zone</Label>
        {value === mine ? null : (
          <Button
            className="h-auto p-0 text-xs"
            onClick={() => onChange(mine)}
            type="button"
            variant="link"
          >
            Use mine ({mine})
          </Button>
        )}
      </div>
      <select
        aria-describedby="cycle-time-zone-hint"
        className="border-input dark:bg-input/30 h-9 w-full rounded-md border bg-transparent px-2.5 text-sm"
        id="cycle-time-zone"
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        {zones.map((zone) => (
          <option key={zone} value={zone}>
            {zone.replaceAll("_", " ")}
          </option>
        ))}
      </select>
      <p className="text-muted-foreground text-xs" id="cycle-time-zone-hint">
        Cycles start and end at midnight here, for everyone on the team.
      </p>
    </div>
  );
}

function CycleSettingsForm({
  team,
  hasPlannedCycles,
  turnOn,
  onDone,
}: {
  team: Team;
  hasPlannedCycles: boolean;
  turnOn: boolean;
  onDone: () => void;
}) {
  const { workspace } = useWorkspace();
  const refresh = useRefreshCycles();
  const [enabled, setEnabled] = useState(turnOn || team.cyclesEnabled);
  const [weeks, setWeeks] = useState(team.cycleDurationWeeks);
  const [upcoming, setUpcoming] = useState(team.upcomingCycleCount);
  const [timeZone, setTimeZone] = useState(team.timeZone);
  const [firstStart, setFirstStart] = useState(() =>
    earliestCycleDay(team.timeZone)
  );
  const turningOn = enabled && !team.cyclesEnabled;
  const askFirstStart = turningOn && !hasPlannedCycles;
  const changed =
    enabled !== team.cyclesEnabled ||
    weeks !== team.cycleDurationWeeks ||
    upcoming !== team.upcomingCycleCount ||
    timeZone !== team.timeZone;

  const save = useMutation({
    mutationFn: () =>
      client.teams.updateCycleSettings({
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: enabled,
        cycleDurationWeeks: weeks,
        upcomingCycleCount: upcoming,
        timeZone,
        firstCycleStartsAt: askFirstStart
          ? midnightInZone(firstStart, timeZone)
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
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <DialogTitle className="pr-8 leading-snug">
        Cycles for {team.name}
      </DialogTitle>
      <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
        <div className="grid gap-1">
          <Label htmlFor="cycle-auto">Plan cycles automatically</Label>
          <p
            className="text-muted-foreground text-xs text-pretty"
            id="cycle-auto-hint"
          >
            {enabled
              ? "When a cycle ends, its unfinished issues move to the next one."
              : "Off: you add each cycle yourself with New cycle."}
          </p>
        </div>
        <Switch
          aria-describedby="cycle-auto-hint"
          checked={enabled}
          id="cycle-auto"
          onCheckedChange={(checked) => setEnabled(checked)}
        />
      </div>
      <NumberChoice
        hint="Weeks"
        legend="Cycle length"
        name="cycle-weeks"
        onChange={setWeeks}
        optionLabel={weeksLabel}
        options={DURATIONS}
        value={weeks}
      />
      {enabled ? (
        <NumberChoice
          hint="Cycles after the current one"
          legend="Plan ahead"
          name="cycle-upcoming"
          onChange={setUpcoming}
          optionLabel={(count) => (count === 1 ? "1 cycle" : `${count} cycles`)}
          options={UPCOMING}
          value={upcoming}
        />
      ) : null}
      <TimeZoneField onChange={setTimeZone} value={timeZone} />
      {askFirstStart ? (
        <>
          <div className="grid gap-2">
            <Label htmlFor="cycle-first-start">First cycle starts</Label>
            <DatePicker
              clearable={false}
              fromDate={earliestCycleDay(timeZone)}
              id="cycle-first-start"
              onChange={(next) => setFirstStart(next ?? "")}
              placeholder="Pick a day"
              value={firstStart}
              variant="outline"
            />
          </div>
          {firstStart ? (
            <CyclePlanPreview
              firstStart={midnightInZone(firstStart, timeZone)}
              timeZone={timeZone}
              upcoming={upcoming}
              weeks={weeks}
            />
          ) : null}
        </>
      ) : null}
      {hasPlannedCycles && changed ? (
        <p className="text-muted-foreground text-xs">
          Cycles already planned keep their dates.
        </p>
      ) : null}
      <DialogFooter>
        <Button
          disabled={
            !changed || (askFirstStart && !firstStart) || save.isPending
          }
          type="submit"
        >
          {turningOn ? "Turn on cycles" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Turns automatic cycles on or off and sets their length. */
export function CycleSettingsDialog({
  team,
  hasPlannedCycles,
  turnOn = false,
  trigger,
}: {
  team: Team;
  hasPlannedCycles: boolean;
  /** Opens with cycles switched on, for a "Turn on cycles" button. */
  turnOn?: boolean;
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
            turnOn={turnOn}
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
  // Days are the team's days, whatever this browser's time zone is.
  const zone = team.timeZone;
  const suggestedEnd = addDaysInZone(
    suggestedStart,
    team.cycleDurationWeeks * 7,
    zone
  );
  const initialStart = dayInZone(cycle?.startsAt ?? suggestedStart, zone);
  const initialEnd = dayInZone(lastDay(cycle?.endsAt ?? suggestedEnd), zone);
  const [start, setStart] = useState(initialStart);
  const [end, setEnd] = useState(initialEnd);
  const startsAt = midnightInZone(start, zone);
  // The last day is inclusive in the form; the cycle closes the next midnight.
  const endsAt = midnightInZone(addDays(end, 1), zone);
  const valid = Boolean(start && end) && endsAt > startsAt;
  const datesLocked = Boolean(cycle?.completedAt);
  // A cycle that has begun keeps its first day; new ones start tomorrow on.
  const started = cycle ? cycle.startsAt <= new Date() : false;

  const save = useMutation({
    mutationFn: () => {
      const fields = { name: name.trim() || null };
      if (cycle) {
        return client.cycles.update({
          workspaceId: workspace.id,
          cycleId: cycle.id,
          ...fields,
          // Only what changed: a start or end the form would round to a
          // day boundary is left exactly as it was.
          ...(datesLocked || start === initialStart ? {} : { startsAt }),
          ...(datesLocked || end === initialEnd ? {} : { endsAt }),
        });
      }
      // Kept suggestions go exactly as suggested: right where the last
      // cycle ends, even when that isn't midnight here (another time zone).
      return client.cycles.create({
        workspaceId: workspace.id,
        teamId: team.id,
        ...fields,
        startsAt: start === initialStart ? suggestedStart : startsAt,
        endsAt: end === initialEnd ? suggestedEnd : endsAt,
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
            disabled={datesLocked || started}
            fromDate={earliestCycleDay(zone)}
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
