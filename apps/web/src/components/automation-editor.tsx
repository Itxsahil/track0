"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@track0/ui/components/dialog";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { Textarea } from "@track0/ui/components/textarea";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import type {
  AutomationAction,
  Trigger,
  TriggerConfig,
} from "@/lib/automations";
import {
  ACTION_TYPES,
  blankAction,
  CATEGORIES,
  TRIGGERS,
} from "@/lib/automations";
import { PRIORITIES } from "@/lib/issue-meta";
import type { Automation } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const SELECT = "border-input bg-background h-8 min-w-0 border px-2 text-xs";
const MAX_ACTIONS = 5;

export interface Draft {
  actions: AutomationAction[];
  condition: string;
  name: string;
  teamId: string;
  trigger: Trigger;
  triggerConfig: TriggerConfig;
}

export const EMPTY_DRAFT: Draft = {
  name: "",
  teamId: "",
  trigger: "issue_created",
  triggerConfig: {},
  condition: "",
  actions: [blankAction("assign")],
};

export function draftOf(rule: Automation): Draft {
  return {
    name: rule.name,
    teamId: rule.teamId ?? "",
    trigger: rule.trigger,
    triggerConfig: rule.triggerConfig,
    condition: rule.condition ?? "",
    actions: rule.actions,
  };
}

/** The labels an automation can use: workspace labels, and its team's. */
function useUsableLabels(teamId: string) {
  const { labels } = useWorkspace();
  return labels.filter((entry) => !entry.teamId || entry.teamId === teamId);
}

function TriggerSettings({
  draft,
  set,
}: {
  draft: Draft;
  set: (change: Partial<Draft>) => void;
}) {
  const labels = useUsableLabels(draft.teamId);
  const config = draft.triggerConfig;
  const setConfig = (change: Partial<TriggerConfig>) =>
    set({ triggerConfig: { ...config, ...change } });
  switch (draft.trigger) {
    case "status_changed":
      return (
        <select
          aria-label="Into"
          className={SELECT}
          onChange={(event) => {
            const found = CATEGORIES.find(
              (entry) => entry.value === event.target.value
            );
            setConfig({ category: found?.value });
          }}
          value={config.category ?? ""}
        >
          <option value="">to any status</option>
          {CATEGORIES.map((entry) => (
            <option key={entry.value} value={entry.value}>
              to {entry.label}
            </option>
          ))}
        </select>
      );
    case "priority_changed":
      return (
        <select
          aria-label="To priority"
          className={SELECT}
          onChange={(event) =>
            setConfig({
              priority:
                event.target.value === ""
                  ? undefined
                  : Number(event.target.value),
            })
          }
          value={config.priority ?? ""}
        >
          <option value="">to any priority</option>
          {PRIORITIES.map((entry) => (
            <option key={entry.value} value={entry.value}>
              to {entry.label}
            </option>
          ))}
        </select>
      );
    case "label_added":
      return (
        <select
          aria-label="Which label"
          className={SELECT}
          onChange={(event) =>
            setConfig({ labelId: event.target.value || undefined })
          }
          value={config.labelId ?? ""}
        >
          <option value="">any label</option>
          {labels.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
      );
    case "assignee_changed":
      return (
        <select
          aria-label="To whom"
          className={SELECT}
          onChange={(event) => {
            const { value } = event.target;
            setConfig({
              assignee:
                value === "none" || value === "anyone" ? value : undefined,
            });
          }}
          value={config.assignee ?? ""}
        >
          <option value="">to anyone or nobody</option>
          <option value="anyone">to someone</option>
          <option value="none">to nobody</option>
        </select>
      );
    case "stale":
      return (
        <span className="flex items-center gap-2 text-xs">
          <Input
            aria-label="Days"
            className="h-8 w-20"
            max={365}
            min={1}
            onChange={(event) =>
              setConfig({ days: Number(event.target.value) || undefined })
            }
            type="number"
            value={config.days ?? ""}
          />
          days without changes (open issues only)
        </span>
      );
    default:
      return null;
  }
}

function ActionValue({
  action,
  teamId,
  onChange,
}: {
  action: AutomationAction;
  onChange: (next: AutomationAction) => void;
  teamId: string;
}) {
  const { members } = useWorkspace();
  const labels = useUsableLabels(teamId);
  const states = useTeamStates(teamId || undefined);
  switch (action.type) {
    case "set_status": {
      const value =
        "stateId" in action
          ? `state:${action.stateId}`
          : `category:${action.category}`;
      return (
        <select
          aria-label="Status"
          className={SELECT}
          onChange={(event) => {
            const [kind, id = ""] = event.target.value.split(":");
            const category = CATEGORIES.find((entry) => entry.value === id);
            if (kind === "state") {
              onChange({ type: "set_status", stateId: id });
            } else if (category) {
              onChange({ type: "set_status", category: category.value });
            }
          }}
          value={value}
        >
          <optgroup label="Any team: the first status of a kind">
            {CATEGORIES.map((entry) => (
              <option key={entry.value} value={`category:${entry.value}`}>
                {entry.label}
              </option>
            ))}
          </optgroup>
          {teamId ? (
            <optgroup label="This team's statuses">
              {(states.data ?? []).map((state) => (
                <option key={state.id} value={`state:${state.id}`}>
                  {state.name}
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      );
    }
    case "set_priority":
      return (
        <select
          aria-label="Priority"
          className={SELECT}
          onChange={(event) =>
            onChange({
              type: "set_priority",
              priority: Number(event.target.value),
            })
          }
          value={action.priority}
        >
          {PRIORITIES.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
        </select>
      );
    case "assign":
      return (
        <select
          aria-label="Person"
          className={SELECT}
          onChange={(event) =>
            onChange({ type: "assign", userId: event.target.value || null })
          }
          value={action.userId ?? ""}
        >
          <option value="">Nobody (unassign)</option>
          {members
            .filter((member) => !member.role.startsWith("guest"))
            .map((member) => (
              <option key={member.id} value={member.id}>
                {member.name}
                {member.isAgent ? " (agent)" : ""}
              </option>
            ))}
        </select>
      );
    case "add_label":
    case "remove_label":
      return (
        <select
          aria-label="Label"
          className={SELECT}
          onChange={(event) =>
            onChange({ type: action.type, labelId: event.target.value })
          }
          value={action.labelId}
        >
          <option disabled value="">
            Pick a label
          </option>
          {labels.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
      );
    case "comment":
      return (
        <Textarea
          aria-label="Comment"
          className="min-h-16 text-xs"
          onChange={(event) =>
            onChange({ type: "comment", body: event.target.value })
          }
          placeholder="Markdown, posted as the automation"
          value={action.body}
        />
      );
    default:
      return null;
  }
}

/** Status actions that name a team's status don't fit an all-teams rule. */
function forTeam(
  actions: AutomationAction[],
  teamId: string
): AutomationAction[] {
  return teamId
    ? actions
    : actions.map((action) =>
        action.type === "set_status" && "stateId" in action
          ? { type: "set_status", category: "started" }
          : action
      );
}

/** Creates or edits an automation. */
export function AutomationEditor({
  initial,
  editing,
  onClose,
}: {
  editing?: Automation;
  initial: Draft;
  onClose: () => void;
}) {
  const { workspace, teams } = useWorkspace();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (change: Partial<Draft>) =>
    setDraft((current) => ({ ...current, ...change }));
  // Actions have no ids, so the editor gives each row one of its own.
  const [keys, setKeys] = useState(() =>
    initial.actions.map(() => crypto.randomUUID())
  );
  const setAction = (index: number, next: AutomationAction) =>
    set({
      actions: draft.actions.map((action, at) =>
        at === index ? next : action
      ),
    });

  const save = useMutation({
    mutationFn: () => {
      const body = {
        workspaceId: workspace.id,
        name: draft.name,
        teamId: draft.teamId || null,
        trigger: draft.trigger,
        triggerConfig: draft.triggerConfig,
        condition: draft.condition.trim() || null,
        actions: draft.actions,
      };
      return editing
        ? client.automations.update({ ...body, id: editing.id })
        : client.automations.create(body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.automations.key() });
      toast.success(editing ? "Automation saved" : "Automation created");
      onClose();
    },
    onError: (error) => setProblem(error.message),
  });

  return (
    <Dialog onOpenChange={(open) => (open ? null : onClose())} open>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogTitle>
          {editing ? "Edit automation" : "New automation"}
        </DialogTitle>
        <DialogDescription>
          It runs as track0, a few seconds after the change. Changes it makes
          never start another automation.
        </DialogDescription>
        <form
          className="grid gap-4"
          id="automation-form"
          onSubmit={(event) => {
            event.preventDefault();
            setProblem(null);
            save.mutate();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="automation-name">Name</Label>
            <Input
              id="automation-name"
              maxLength={100}
              onChange={(event) => set({ name: event.target.value })}
              placeholder="Urgent bugs go to on-call"
              required
              value={draft.name}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="automation-team">Issues in</Label>
            <select
              className={SELECT}
              id="automation-team"
              onChange={(event) =>
                set({
                  teamId: event.target.value,
                  actions: forTeam(draft.actions, event.target.value),
                })
              }
              value={draft.teamId}
            >
              <option value="">Every team</option>
              {teams.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </div>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-xs font-medium">When</legend>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Trigger"
                className={SELECT}
                onChange={(event) => {
                  const found = TRIGGERS.find(
                    (entry) => entry.value === event.target.value
                  );
                  if (found) {
                    set({
                      trigger: found.value,
                      triggerConfig: found.value === "stale" ? { days: 7 } : {},
                    });
                  }
                }}
                value={draft.trigger}
              >
                {TRIGGERS.map((entry) => (
                  <option key={entry.value} value={entry.value}>
                    {entry.label}
                  </option>
                ))}
              </select>
              <TriggerSettings draft={draft} set={set} />
            </div>
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor="automation-condition">
              And it matches (optional)
            </Label>
            <Input
              className="font-mono text-xs"
              id="automation-condition"
              maxLength={500}
              onChange={(event) => set({ condition: event.target.value })}
              placeholder="label:bug priority:urgent,high -assignee:none"
              value={draft.condition}
            />
            <span className="text-muted-foreground text-xs">
              A query like the issue list's. “me” means you.
            </span>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-xs font-medium">Then</legend>
            {draft.actions.map((action, index) => (
              <div
                className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-start gap-2 sm:grid-cols-[10rem_1fr_auto]"
                key={keys[index] ?? action.type}
              >
                <select
                  aria-label={`Action ${index + 1}`}
                  className={SELECT}
                  onChange={(event) => {
                    const found = ACTION_TYPES.find(
                      (entry) => entry.value === event.target.value
                    );
                    if (found) {
                      setAction(index, blankAction(found.value));
                    }
                  }}
                  value={action.type}
                >
                  {ACTION_TYPES.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </select>
                <ActionValue
                  action={action}
                  onChange={(next) => setAction(index, next)}
                  teamId={draft.teamId}
                />
                <Button
                  aria-label={`Remove action ${index + 1}`}
                  disabled={draft.actions.length === 1}
                  onClick={() => {
                    set({
                      actions: draft.actions.filter((_, at) => at !== index),
                    });
                    setKeys((current) =>
                      current.filter((_, at) => at !== index)
                    );
                  }}
                  size="icon-sm"
                  type="button"
                  variant="ghost"
                >
                  <XIcon />
                </Button>
              </div>
            ))}
            {draft.actions.length < MAX_ACTIONS ? (
              <div>
                <Button
                  onClick={() => {
                    set({
                      actions: [...draft.actions, blankAction("add_label")],
                    });
                    setKeys((current) => [...current, crypto.randomUUID()]);
                  }}
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  <PlusIcon /> Add action
                </Button>
              </div>
            ) : null}
          </fieldset>
          {problem ? (
            <p className="text-xs text-[var(--delta-bad)]" role="alert">
              {problem}
            </p>
          ) : null}
        </form>
        <DialogFooter>
          <Button onClick={onClose} type="button" variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            form="automation-form"
            type="submit"
          >
            {editing ? "Save" : "Create automation"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
