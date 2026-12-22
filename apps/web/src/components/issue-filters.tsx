"use client";

import { Button } from "@track0/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Input } from "@track0/ui/components/input";
import { cn } from "@track0/ui/lib/utils";
import { CircleHelpIcon, SearchIcon, XIcon } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { LabelDot, PRIORITIES, PriorityIcon } from "@/lib/issue-meta";
import { useWorkspace } from "@/lib/workspace";
import { client } from "@/utils/orpc";

const ANY = "any";
/** The URL parameters that filter issues; q holds a TQL query. */
const FILTER_PARAMS = ["assignee", "priority", "label", "q"];
/** A sort: term in a query; the server then decides the order. */
const SORT_TERM = /(?:^|[\s(])sort:/iu;

export interface IssueFilters {
  /** A user id, or null for unassigned. */
  assigneeId?: string | null;
  labelId?: string;
  priority?: number;
  /** A TQL query, such as `label:bug -state:Done sort:priority`. */
  query?: string;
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
    query: params.get("q") || undefined,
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

  const active = FILTER_PARAMS.some((name) => params.has(name));
  const clear = () => {
    const next = new URLSearchParams(params);
    for (const name of FILTER_PARAMS) {
      next.delete(name);
    }
    const query = next.toString();
    window.history.replaceState(null, "", query ? `?${query}` : "?");
  };

  const sorted = SORT_TERM.test(filters.query ?? "");
  return { filters, view, set, active, clear, params, sorted };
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

const EXAMPLES = [
  ["assignee:me is:open sort:priority", "My open issues, most urgent first"],
  ["label:bug,regression -state:Done", "Bugs and regressions not done yet"],
  ["is:overdue OR due:<+7d", "Overdue or due within a week"],
  ['state:"In Progress" updated:<-14d', "In progress, untouched for 2 weeks"],
  ["is:blocked cycle:current", "Blocked issues in the current cycle"],
  ['"Customer tier":Gold priority:urgent,high', "A custom field, by name"],
  ["checkout fails", "Words in the title or description"],
] as const;

const KEYS = [
  ["team", "ENG"],
  ["state", '"In Progress"'],
  ["is", "open closed started blocked blocking overdue archived"],
  ["assignee / creator", "me none Ada"],
  ["label", "bug,regression none"],
  ["priority", "urgent high medium low none"],
  ["cycle", "current next previous 7 none"],
  ["project / parent", '"Launch" ENG-12 none'],
  ["due / created / updated / completed", "<2027-01-31 >-7d today"],
  ["estimate", ">=3 none"],
  ["sort", "priority created updated due title -created"],
] as const;

function QueryHelp({ onPick }: { onPick: (query: string) => void }) {
  return (
    <div className="bg-popover text-popover-foreground ring-border absolute top-full right-0 z-20 mt-1 grid w-[30rem] gap-3 p-3 text-xs shadow-md ring-1">
      <p className="text-muted-foreground">
        Filters next to each other must all match. Use <code>OR</code>,{" "}
        <code>-</code> or <code>NOT</code> to exclude, parentheses to group, and
        commas for either value: <code>label:bug,regression</code>.
      </p>
      <div className="grid gap-1">
        {EXAMPLES.map(([query, meaning]) => (
          <button
            className="hover:bg-muted grid grid-cols-[1fr_auto] gap-3 px-1.5 py-1 text-left"
            key={query}
            onClick={() => onPick(query)}
            type="button"
          >
            <code className="truncate">{query}</code>
            <span className="text-muted-foreground">{meaning}</span>
          </button>
        ))}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 border-t pt-2">
        {KEYS.map(([key, values]) => (
          <div className="contents" key={key}>
            <dt className="font-medium">{key}:</dt>
            <dd className="text-muted-foreground font-mono">{values}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * A TQL query, kept in ?q=. Enter checks it with the server before
 * applying it, so a mistake is explained here instead of emptying the list.
 */
function QueryInput() {
  const { workspace, me } = useWorkspace();
  const { params, set } = useIssueFilters(me.id);
  const applied = params.get("q") ?? "";
  const [draft, setDraft] = useState(applied);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  // Clearing the filters elsewhere empties the box too.
  useEffect(() => {
    setDraft(applied);
  }, [applied]);

  const apply = async (text: string) => {
    const query = text.trim();
    setDraft(query);
    setHelpOpen(false);
    if (!query) {
      setError(null);
      set("q", null);
      return;
    }
    setChecking(true);
    try {
      await client.issues.list({ workspaceId: workspace.id, query, limit: 1 });
      setError(null);
      set("q", query);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form
      className="relative flex items-center"
      onSubmit={(event) => {
        event.preventDefault();
        apply(draft);
      }}
    >
      <SearchIcon className="text-muted-foreground pointer-events-none absolute left-2 size-3.5" />
      <Input
        aria-invalid={error ? true : undefined}
        aria-label="Filter with a query"
        className="h-7 w-60 pr-7 pl-7 font-mono text-xs transition-[width] focus:w-[26rem]"
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setDraft(applied);
            setError(null);
            setHelpOpen(false);
            event.currentTarget.blur();
          }
        }}
        placeholder="label:bug assignee:me is:open"
        spellCheck={false}
        value={draft}
      />
      <button
        aria-expanded={helpOpen}
        aria-label="Query syntax"
        className="text-muted-foreground hover:text-foreground absolute right-1.5"
        onClick={() => setHelpOpen((open) => !open)}
        type="button"
      >
        <CircleHelpIcon className="size-3.5" />
      </button>
      {error ? (
        <p
          className="bg-popover text-destructive ring-destructive/40 absolute top-full right-0 z-20 mt-1 w-[26rem] p-2 text-xs shadow-md ring-1"
          role="alert"
        >
          {error}
        </p>
      ) : null}
      {helpOpen && !error ? <QueryHelp onPick={apply} /> : null}
      {checking ? <span className="sr-only">Checking the query</span> : null}
    </form>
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
      <QueryInput />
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
