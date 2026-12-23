"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { useState } from "react";
import { toast } from "sonner";

import { SLA_PRIORITIES } from "@/lib/sla";
import type { Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type Unit = "hours" | "days";
type PriorityKey = (typeof SLA_PRIORITIES)[number]["key"];
interface Row {
  amount: string;
  unit: Unit;
}

/** One value per priority, built by calling make with each key. */
function byPriority<T>(make: (key: PriorityKey) => T): Record<PriorityKey, T> {
  return { "1": make("1"), "2": make("2"), "3": make("3"), "4": make("4") };
}

/** Stored hours shown as days when they divide evenly. */
function toRow(hours: number | null | undefined): Row {
  if (!hours) {
    return { amount: "", unit: "hours" };
  }
  return hours % 24 === 0
    ? { amount: String(hours / 24), unit: "days" }
    : { amount: String(hours), unit: "hours" };
}

function toHours(row: Row): number | null {
  const amount = Number(row.amount);
  if (!row.amount.trim() || Number.isNaN(amount) || amount <= 0) {
    return null;
  }
  return row.unit === "days" ? amount * 24 : amount;
}

function useSaveProcess(team: Team) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      slaHours?: Record<PriorityKey, number | null>;
      triageEnabled?: boolean;
    }) =>
      client.teams.updateProcess({
        workspaceId: workspace.id,
        teamId: team.id,
        ...input,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
      queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
      queryClient.invalidateQueries({ queryKey: orpc.triage.key() });
    },
    onError: (error) => toast.error(error.message),
  });
}

function TriageSetting({ team, canEdit }: { canEdit: boolean; team: Team }) {
  const save = useSaveProcess(team);
  return (
    <section className="grid gap-2">
      <h2 className="text-sm font-medium">Triage</h2>
      <Label className="flex items-start gap-2 text-xs font-normal">
        <Checkbox
          checked={team.triageEnabled}
          disabled={!canEdit || save.isPending}
          onCheckedChange={(checked) =>
            save.mutate(
              { triageEnabled: checked },
              {
                onSuccess: () =>
                  toast.success(
                    checked
                      ? "Triage is on"
                      : "Triage is off; waiting issues moved to the backlog"
                  ),
              }
            )
          }
        />
        <span className="grid gap-0.5">
          <span>Use a triage queue</span>
          <span className="text-muted-foreground">
            Issues filed without a status, and everything guests and agents
            file, wait on the Triage tab until someone accepts, declines or
            snoozes them. Turning it off moves waiting issues to the backlog.
          </span>
        </span>
      </Label>
    </section>
  );
}

function SlaSetting({ team, canEdit }: { canEdit: boolean; team: Team }) {
  const save = useSaveProcess(team);
  const [rows, setRows] = useState(() =>
    byPriority((key) => toRow(team.slaHours[key]))
  );
  const set = (key: PriorityKey, change: Partial<Row>) =>
    setRows((current) => ({
      ...current,
      [key]: { ...current[key], ...change },
    }));
  const hours = byPriority((key) => toHours(rows[key]));
  const changed = SLA_PRIORITIES.some(
    (priority) => hours[priority.key] !== (team.slaHours[priority.key] ?? null)
  );
  return (
    <section className="grid gap-2">
      <h2 className="text-sm font-medium">SLAs</h2>
      <p className="text-muted-foreground text-xs">
        How long an issue of each priority has to be done, counted in clock
        hours from when it gets the priority. track0 warns followers when 75% of
        the time is used and again when it runs out. Leave a priority empty for
        no SLA. Saving moves the deadlines of open issues.
      </p>
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate(
            { slaHours: hours },
            { onSuccess: () => toast.success("SLAs saved") }
          );
        }}
      >
        <div className="grid max-w-md gap-1.5 border-t pt-2">
          {SLA_PRIORITIES.map((priority) => (
            <div
              className="grid grid-cols-[6rem_6rem_7rem] items-center gap-2 text-xs"
              key={priority.key}
            >
              <Label htmlFor={`sla-${priority.key}`}>{priority.label}</Label>
              <Input
                className="h-8"
                disabled={!canEdit}
                id={`sla-${priority.key}`}
                inputMode="decimal"
                min={0}
                onChange={(event) =>
                  set(priority.key, { amount: event.target.value })
                }
                placeholder="No SLA"
                step="any"
                type="number"
                value={rows[priority.key].amount}
              />
              <select
                aria-label={`${priority.label} unit`}
                className="border-input bg-background h-8 rounded-md border px-2 text-xs"
                disabled={!canEdit}
                onChange={(event) =>
                  set(priority.key, {
                    unit: event.target.value === "days" ? "days" : "hours",
                  })
                }
                value={rows[priority.key].unit}
              >
                <option value="hours">hours</option>
                <option value="days">days</option>
              </select>
            </div>
          ))}
        </div>
        {canEdit ? (
          <div>
            <Button
              disabled={!changed || save.isPending}
              size="sm"
              type="submit"
            >
              Save SLAs
            </Button>
          </div>
        ) : null}
      </form>
    </section>
  );
}

/** Triage and SLA settings, at the top of a team's Workflow tab. */
export function TeamProcessSettings({
  team,
  canEdit,
}: {
  canEdit: boolean;
  team: Team;
}) {
  return (
    <div className="grid gap-6 border-b pb-6">
      <TriageSetting canEdit={canEdit} team={team} />
      <SlaSetting
        canEdit={canEdit}
        key={JSON.stringify(team.slaHours)}
        team={team}
      />
    </div>
  );
}
