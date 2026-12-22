"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon } from "lucide-react";
import { useParams } from "next/navigation";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { TeamProcessSettings } from "@/components/team-process-settings";
import { TeamTabs } from "@/components/team-tabs";
import { StateIcon } from "@/lib/issue-meta";
import type { Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const CATEGORIES = [
  {
    value: "backlog",
    label: "Backlog",
    note: "Ideas and issues nobody has planned yet. New issues start here.",
  },
  { value: "unstarted", label: "Unstarted", note: "Planned, not begun." },
  {
    value: "started",
    label: "Started",
    note: "Being worked on. Moving here sets when work started.",
  },
  {
    value: "completed",
    label: "Completed",
    note: "Finished. Merged pull requests move issues to the first of these.",
  },
  {
    value: "canceled",
    label: "Canceled",
    note: 'Won\'t be done. A state named "Duplicate" closes duplicates.',
  },
] as const;
type Category = (typeof CATEGORIES)[number]["value"];

const DEFAULT_COLORS: Record<Category, string> = {
  backlog: "#95a2b3",
  unstarted: "#e2e2e2",
  started: "#f2c94c",
  completed: "#4cb782",
  canceled: "#95a2b3",
};

interface StateRow {
  category: Category;
  color: string;
  id: string;
  issueCount: number;
  name: string;
}

function useCanEdit() {
  const { me, members } = useWorkspace();
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  return role.startsWith("owner") || role.startsWith("admin");
}

function useRefresh() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
    queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
  };
}

/** Shown under a state while deleting it: where its issues should go. */
function DeleteConfirm({
  onCancel,
  others,
  state,
}: {
  onCancel: () => void;
  others: StateRow[];
  state: StateRow;
}) {
  const { workspace } = useWorkspace();
  const refresh = useRefresh();
  const [target, setTarget] = useState(others[0]?.id ?? "");
  const remove = useMutation({
    mutationFn: () =>
      client.teams.deleteState({
        workspaceId: workspace.id,
        stateId: state.id,
        moveToStateId: target,
      }),
    onSuccess: (result) => {
      toast.success(
        result.movedIssueIds.length > 0
          ? `Deleted ${state.name} and moved ${result.movedIssueIds.length} issues`
          : `Deleted ${state.name}`
      );
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  let moveLabel = `Move its ${state.issueCount} issues to`;
  if (state.issueCount === 0) {
    moveLabel = "Issues moved here later would go to";
  } else if (state.issueCount === 1) {
    moveLabel = "Move its issue to";
  }
  return (
    <div className="bg-muted/40 mb-2 flex flex-wrap items-center gap-2 rounded-lg border p-2 text-xs">
      <label htmlFor={`move-${state.id}`}>{moveLabel}</label>
      <select
        className="border-input bg-background h-7 rounded-md border px-1 text-xs"
        id={`move-${state.id}`}
        onChange={(event) => setTarget(event.target.value)}
        value={target}
      >
        {others.map((other) => (
          <option key={other.id} value={other.id}>
            {other.name}
          </option>
        ))}
      </select>
      <span className="ml-auto flex gap-2">
        <Button onClick={onCancel} size="xs" variant="ghost">
          Cancel
        </Button>
        <Button
          disabled={!target || remove.isPending}
          onClick={() => remove.mutate()}
          size="xs"
          variant="destructive"
        >
          Delete {state.name}
        </Button>
      </span>
    </div>
  );
}

function StateItem({
  state,
  states,
  canEdit,
  onMove,
}: {
  canEdit: boolean;
  onMove: (direction: -1 | 1) => void;
  state: StateRow;
  states: StateRow[];
}) {
  const { workspace } = useWorkspace();
  const refresh = useRefresh();
  const [name, setName] = useState(state.name);
  const [deleting, setDeleting] = useState(false);
  const update = useMutation({
    mutationFn: (change: { color?: string; name?: string }) =>
      client.teams.updateState({
        workspaceId: workspace.id,
        stateId: state.id,
        ...change,
      }),
    onSuccess: refresh,
    onError: (error) => {
      setName(state.name);
      toast.error(error.message);
    },
  });
  const siblings = states.filter((other) => other.category === state.category);
  const index = siblings.findIndex((other) => other.id === state.id);
  const saveName = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== state.name) {
      update.mutate({ name: trimmed });
    } else {
      setName(state.name);
    }
  };

  return (
    <li className="border-b">
      <div className="flex items-center gap-3 py-2">
        <StateIcon category={state.category} color={state.color} />
        <input
          aria-label={`Color of ${state.name}`}
          className="h-6 w-8 cursor-pointer border-0 bg-transparent p-0 disabled:cursor-default"
          disabled={!canEdit}
          onChange={(event) => update.mutate({ color: event.target.value })}
          type="color"
          value={state.color}
        />
        <Input
          aria-label={`Name of ${state.name}`}
          className="h-8 max-w-64"
          disabled={!canEdit}
          maxLength={40}
          onBlur={saveName}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
          value={name}
        />
        <span className="text-muted-foreground w-20 text-xs">
          {state.issueCount === 1 ? "1 issue" : `${state.issueCount} issues`}
        </span>
        {canEdit ? (
          <span className="ml-auto flex items-center gap-1">
            <Button
              aria-label={`Move ${state.name} up`}
              disabled={index <= 0}
              onClick={() => onMove(-1)}
              size="icon-xs"
              variant="ghost"
            >
              <ArrowUpIcon />
            </Button>
            <Button
              aria-label={`Move ${state.name} down`}
              disabled={index >= siblings.length - 1}
              onClick={() => onMove(1)}
              size="icon-xs"
              variant="ghost"
            >
              <ArrowDownIcon />
            </Button>
            {siblings.length > 1 ? (
              <Button
                aria-label={`Delete ${state.name}`}
                disabled={deleting}
                onClick={() => setDeleting(true)}
                size="xs"
                variant="ghost"
              >
                Delete
              </Button>
            ) : null}
          </span>
        ) : null}
      </div>
      {deleting ? (
        <DeleteConfirm
          onCancel={() => setDeleting(false)}
          others={states.filter((other) => other.id !== state.id)}
          state={state}
        />
      ) : null}
    </li>
  );
}

function AddState({ team, category }: { category: Category; team: Team }) {
  const { workspace } = useWorkspace();
  const refresh = useRefresh();
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () =>
      client.teams.createState({
        workspaceId: workspace.id,
        teamId: team.id,
        name: name.trim(),
        category,
        color: DEFAULT_COLORS[category],
      }),
    onSuccess: () => {
      setName("");
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) {
      create.mutate();
    }
  };
  return (
    <form className="flex items-center gap-2 py-2" onSubmit={onSubmit}>
      <PlusIcon className="text-muted-foreground size-4" />
      <Input
        aria-label={`New ${category} state`}
        className="h-8 max-w-64"
        maxLength={40}
        onChange={(event) => setName(event.target.value)}
        placeholder="Add a state"
        value={name}
      />
      <Button
        disabled={!name.trim() || create.isPending}
        size="xs"
        type="submit"
        variant="outline"
      >
        Add
      </Button>
    </form>
  );
}

function Workflow({ team }: { team: Team }) {
  const { workspace } = useWorkspace();
  const refresh = useRefresh();
  const canEdit = useCanEdit();
  const workflow = useQuery(
    orpc.teams.workflow.queryOptions({
      input: { workspaceId: workspace.id, teamId: team.id },
    })
  );
  const reorder = useMutation({
    mutationFn: (stateIds: string[]) =>
      client.teams.reorderStates({
        workspaceId: workspace.id,
        teamId: team.id,
        stateIds,
      }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  if (!workflow.data) {
    return <Loader />;
  }
  const states = workflow.data;

  const move = (state: StateRow, direction: -1 | 1) => {
    const ids = states.map((entry) => entry.id);
    const at = ids.indexOf(state.id);
    const other = states[at + direction];
    if (!other || other.category !== state.category) {
      return;
    }
    ids[at] = other.id;
    ids[at + direction] = state.id;
    reorder.mutate(ids);
  };

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-6">
      <TeamProcessSettings canEdit={canEdit} team={team} />
      <p className="text-muted-foreground text-xs">
        Each state belongs to a category, which decides what it means: cycle
        progress, cycle time and the GitHub app go by categories, so you can
        name states however your team works. Board columns follow this order.
        {canEdit
          ? ""
          : " Only workspace owners and admins can change the workflow."}
      </p>
      {CATEGORIES.map((category) => (
        <section className="grid gap-1" key={category.value}>
          <h2 className="text-sm font-medium">{category.label}</h2>
          <p className="text-muted-foreground text-xs">{category.note}</p>
          <ul className="grid border-t">
            {states
              .filter((state) => state.category === category.value)
              .map((state) => (
                <StateItem
                  canEdit={canEdit}
                  key={`${state.id}-${state.name}`}
                  onMove={(direction) => move(state, direction)}
                  state={state}
                  states={states}
                />
              ))}
          </ul>
          {canEdit ? <AddState category={category.value} team={team} /> : null}
        </section>
      ))}
    </div>
  );
}

export default function TeamWorkflowPage() {
  const { teamKey } = useParams<{ teamKey: string }>();
  const { teams, ready } = useWorkspace();
  const team = teams.find((entry) => entry.key === teamKey.toUpperCase());
  if (!ready) {
    return <Loader />;
  }
  if (!team) {
    return (
      <p className="p-8 text-sm">There's no team with the key {teamKey}.</p>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <PageHeader title={<TeamTabs active="workflow" team={team} />} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Workflow team={team} />
      </div>
    </div>
  );
}
