"use client";

import { Button } from "@track0/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { cn } from "@track0/ui/lib/utils";
import { XIcon } from "lucide-react";
import { useSearchParams } from "next/navigation";

import { LabelDot, PRIORITIES, PriorityIcon } from "@/lib/issue-meta";
import { useWorkspace } from "@/lib/workspace";

const ANY = "any";

export interface IssueFilters {
  /** A user id, or null for unassigned. */
  assigneeId?: string | null;
  labelId?: string;
  priority?: number;
}

/** "me" → your id, "none" → unassigned (null), anything else as given. */
function parseAssignee(
  value: string | null,
  meId: string
): string | null | undefined {
  if (value === "me") {
    return meId;
  }
  if (value === "none") {
    return null;
  }
  return value ?? undefined;
}

/**
 * Filters and the view live in the URL (?assignee=me&priority=1&view=board),
 * so a filtered view can be bookmarked and shared.
 */
export function useIssueFilters(meId: string) {
  const params = useSearchParams();
  const assignee = params.get("assignee");
  const priority = params.get("priority");
  const filters: IssueFilters = {
    assigneeId: parseAssignee(assignee, meId),
    labelId: params.get("label") ?? undefined,
    priority: priority === null ? undefined : Number(priority),
  };
  const view: "list" | "board" =
    params.get("view") === "board" ? "board" : "list";

  // The App Router follows history.replaceState, so this updates
  // useSearchParams without a navigation.
  const set = (name: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) {
      next.delete(name);
    } else {
      next.set(name, value);
    }
    const query = next.toString();
    window.history.replaceState(null, "", query ? `?${query}` : "?");
  };

  const active = ["assignee", "priority", "label"].some((name) =>
    params.has(name)
  );
  const clear = () => {
    const next = new URLSearchParams(params);
    for (const name of ["assignee", "priority", "label"]) {
      next.delete(name);
    }
    const query = next.toString();
    window.history.replaceState(null, "", query ? `?${query}` : "?");
  };

  return { filters, view, set, active, clear, params };
}

function FilterMenu({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string; icon?: React.ReactNode }[];
  onChange: (value: string | null) => void;
}) {
  const selected = options.find((option) => option.value === value);
  const triggerText = selected ? selected.label : label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            className={cn(selected && "ring-primary/40 ring-1")}
            size="sm"
            variant="ghost"
          />
        }
      >
        {selected ? selected.icon : null}
        {triggerText}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-44">
        <DropdownMenuRadioGroup
          onValueChange={(next) => onChange(next === ANY ? null : String(next))}
          value={value}
        >
          <DropdownMenuRadioItem value={ANY}>
            Any {label.toLowerCase()}
          </DropdownMenuRadioItem>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.icon}
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function IssueFilterBar({
  teamId,
  showAssignee = true,
}: {
  teamId?: string;
  showAssignee?: boolean;
}) {
  const { me, members, labels } = useWorkspace();
  const { params, set, active, clear } = useIssueFilters(me.id);
  const usableLabels = labels.filter(
    (label) => !teamId || label.teamId === null || label.teamId === teamId
  );

  return (
    <div className="flex items-center gap-1">
      {showAssignee ? (
        <FilterMenu
          label="Assignee"
          onChange={(value) => set("assignee", value)}
          options={[
            { value: "me", label: "Me" },
            { value: "none", label: "Unassigned" },
            ...members
              .filter((member) => member.id !== me.id)
              .map((member) => ({ value: member.id, label: member.name })),
          ]}
          value={params.get("assignee") ?? ANY}
        />
      ) : null}
      <FilterMenu
        label="Priority"
        onChange={(value) => set("priority", value)}
        options={PRIORITIES.map((entry) => ({
          value: String(entry.value),
          label: entry.label,
          icon: <PriorityIcon priority={entry.value} />,
        }))}
        value={params.get("priority") ?? ANY}
      />
      <FilterMenu
        label="Label"
        onChange={(value) => set("label", value)}
        options={usableLabels.map((label) => ({
          value: label.id,
          label: label.name,
          icon: <LabelDot color={label.color} />,
        }))}
        value={params.get("label") ?? ANY}
      />
      {active ? (
        <Button
          aria-label="Clear filters"
          onClick={clear}
          size="icon-sm"
          variant="ghost"
        >
          <XIcon />
        </Button>
      ) : null}
    </div>
  );
}
