"use client";

import { Button } from "@track0/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { cn } from "@track0/ui/lib/utils";
import {
  BotIcon,
  CircleUserIcon,
  InboxIcon,
  RefreshCwIcon,
  TagIcon,
} from "lucide-react";
import { cycleDates, cycleTitle, useTeamCycles } from "@/lib/cycles";
import {
  Avatar,
  LabelDot,
  PRIORITIES,
  PriorityIcon,
  priorityLabel,
  StateIcon,
} from "@/lib/issue-meta";
import type { WorkflowState } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";

/**
 * "icon" shows only the icon (list rows, cards); "full" adds the value's
 * name (issue page sidebar, create dialog).
 */
export type Look = "icon" | "full";

export function triggerButton(look: Look, label: string) {
  return (
    <Button
      aria-label={label}
      className={cn(look === "full" && "max-w-full min-w-0 justify-start")}
      size={look === "icon" ? "icon-xs" : "sm"}
      title={label}
      variant="ghost"
    />
  );
}

/** Stops a click on a picker from also opening the row it sits in. */
export function stopRowClick(event: React.MouseEvent) {
  event.stopPropagation();
}

const TRIAGE = "__triage__";

export function StatePicker({
  teamId,
  stateId,
  stateName,
  category,
  onChange,
  triage,
  look = "icon",
}: {
  teamId: string;
  stateId: string;
  stateName: string;
  category: WorkflowState["category"];
  onChange: (state: WorkflowState) => void;
  /**
   * Offers "Triage" as a choice (the create dialog, for teams with triage
   * on). While it's selected no state is checked, though the issue sits
   * in a backlog state underneath.
   */
  triage?: { selected: boolean; onSelect: () => void };
  look?: Look;
}) {
  const states = useTeamStates(teamId);
  const current = states.data?.find((state) => state.id === stateId);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, `Status: ${stateName}`)}
      >
        <StateIcon category={category} color={current?.color} />
        {look === "full" && stateName}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-44" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Status</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(value) => {
              if (value === TRIAGE) {
                triage?.onSelect();
                return;
              }
              const next = states.data?.find((state) => state.id === value);
              if (next) {
                onChange(next);
              }
            }}
            value={triage?.selected ? TRIAGE : stateId}
          >
            {triage ? (
              <DropdownMenuRadioItem value={TRIAGE}>
                <InboxIcon className="text-muted-foreground" />
                Triage
              </DropdownMenuRadioItem>
            ) : null}
            {(states.data ?? []).map((state) => (
              <DropdownMenuRadioItem key={state.id} value={state.id}>
                <StateIcon category={state.category} color={state.color} />
                {state.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function PriorityPicker({
  priority,
  onChange,
  look = "icon",
}: {
  priority: number;
  onChange: (priority: number) => void;
  look?: Look;
}) {
  const label = priorityLabel(priority);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, `Priority: ${label}`)}
      >
        <PriorityIcon priority={priority} />
        {look === "full" && label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-40" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Priority</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(value) => onChange(Number(value))}
            value={String(priority)}
          >
            {PRIORITIES.map((entry) => (
              <DropdownMenuRadioItem
                key={entry.value}
                value={String(entry.value)}
              >
                <PriorityIcon priority={entry.value} />
                {entry.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const UNASSIGNED = "__unassigned__";

export function AssigneePicker({
  assigneeId,
  onChange,
  look = "icon",
  role = "Assignee",
  emptyLabel = "Unassigned",
}: {
  assigneeId: string | null;
  onChange: (assigneeId: string | null) => void;
  look?: Look;
  /** What the person is, such as "Lead". */
  role?: string;
  emptyLabel?: string;
}) {
  const { members } = useWorkspace();
  const assignee = members.find((member) => member.id === assigneeId);
  const label = assignee ? assignee.name : emptyLabel;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, `${role}: ${label}`)}
      >
        {assignee ? (
          <Avatar image={assignee.image} name={assignee.name} />
        ) : (
          <CircleUserIcon className="text-muted-foreground" />
        )}
        {look === "full" && label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>{role}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(value) =>
              onChange(value === UNASSIGNED ? null : String(value))
            }
            value={assigneeId ?? UNASSIGNED}
          >
            <DropdownMenuRadioItem value={UNASSIGNED}>
              <CircleUserIcon className="text-muted-foreground" />
              {emptyLabel}
            </DropdownMenuRadioItem>
            {members.map((member) => (
              <DropdownMenuRadioItem key={member.id} value={member.id}>
                <Avatar image={member.image} name={member.name} />
                {member.name}
                {member.isAgent ? (
                  <span className="text-muted-foreground ml-auto flex items-center gap-1 text-[10px]">
                    <BotIcon className="size-3" />
                    Agent
                  </span>
                ) : null}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function LabelPicker({
  teamId,
  labelIds,
  onChange,
  look = "icon",
}: {
  teamId: string;
  labelIds: string[];
  onChange: (labelIds: string[]) => void;
  look?: Look;
}) {
  const { labels } = useWorkspace();
  const usable = labels.filter(
    (label) => label.teamId === null || label.teamId === teamId
  );
  const selected = usable.filter((label) => labelIds.includes(label.id));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, "Labels")}
      >
        <TagIcon className="text-muted-foreground" />
        {look === "full" && (
          <span className="truncate">
            {selected.length > 0
              ? selected.map((label) => label.name).join(", ")
              : "Add labels"}
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {usable.length > 0 ? "Labels" : "No labels yet: add them in Labels"}
          </DropdownMenuLabel>
          {usable.map((label) => (
            <DropdownMenuCheckboxItem
              checked={labelIds.includes(label.id)}
              closeOnClick={false}
              key={label.id}
              onCheckedChange={(checked) =>
                onChange(
                  checked
                    ? [...labelIds, label.id]
                    : labelIds.filter((id) => id !== label.id)
                )
              }
            >
              <LabelDot color={label.color} />
              {label.name}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NO_CYCLE = "__no_cycle__";

/**
 * Picks one of the team's open cycles. Shows nothing when the team has
 * no open cycles and the issue isn't in one, so teams without cycles
 * don't see it.
 */
export function CyclePicker({
  teamId,
  cycleId,
  onChange,
  look = "icon",
}: {
  teamId: string;
  cycleId: string | null;
  onChange: (cycleId: string | null) => void;
  look?: Look;
}) {
  const cycles = useTeamCycles(teamId);
  const { teams } = useWorkspace();
  const timeZone =
    teams.find((entry) => entry.id === teamId)?.timeZone ?? "UTC";
  const all = cycles.data ?? [];
  const open = all.filter((cycle) => cycle.status !== "completed");
  const current = all.find((cycle) => cycle.id === cycleId);
  if (open.length === 0 && !current) {
    return null;
  }
  const label = current ? cycleTitle(current) : "No cycle";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, `Cycle: ${label}`)}
      >
        <RefreshCwIcon className="text-muted-foreground" />
        {look === "full" && label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-56" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Cycle</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(value) =>
              onChange(value === NO_CYCLE ? null : String(value))
            }
            value={cycleId ?? NO_CYCLE}
          >
            <DropdownMenuRadioItem value={NO_CYCLE}>
              No cycle
            </DropdownMenuRadioItem>
            {open.map((cycle) => (
              <DropdownMenuRadioItem key={cycle.id} value={cycle.id}>
                <span className="truncate">{cycleTitle(cycle)}</span>
                <span className="text-muted-foreground ml-auto pl-2 text-[11px]">
                  {cycle.status === "current"
                    ? "Current"
                    : cycleDates(cycle, timeZone)}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Small colored chips for an issue's labels. */
export function LabelChips({ labelIds }: { labelIds: string[] }) {
  const { labels } = useWorkspace();
  const shown = labels.filter((label) => labelIds.includes(label.id));
  return (
    <>
      {shown.map((label) => (
        <span
          className="ring-border inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium ring-1"
          key={label.id}
        >
          <LabelDot color={label.color} />
          {label.name}
        </span>
      ))}
    </>
  );
}
