"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@track0/ui/components/dialog";
import { Label } from "@track0/ui/components/label";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  PlusIcon,
  ZapIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import type { Draft } from "@/components/automation-editor";
import {
  AutomationEditor,
  draftOf,
  EMPTY_DRAFT,
} from "@/components/automation-editor";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { describeAction, describeTrigger } from "@/lib/automations";
import { shortDuration } from "@/lib/sla";
import type { Automation } from "@/lib/types";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

/** Ready-made rules to start from. */
const EXAMPLES: { title: string; draft: Draft }[] = [
  {
    title: "Urgent issues get an owner",
    draft: {
      ...EMPTY_DRAFT,
      name: "Urgent issues get an owner",
      condition: "priority:urgent assignee:none",
      actions: [
        { type: "assign_creator" },
        {
          type: "comment",
          body: "Urgent and unassigned, so it went to whoever filed it. Hand it on if someone else should take it.",
        },
      ],
    },
  },
  {
    title: "Thank people when work ships",
    draft: {
      ...EMPTY_DRAFT,
      name: "Thanks on done",
      trigger: "status_changed",
      triggerConfig: { category: "completed" },
      actions: [{ type: "comment", body: "Shipped. Thanks!" }],
    },
  },
  {
    title: "Nudge issues nobody touched in two weeks",
    draft: {
      ...EMPTY_DRAFT,
      name: "Nudge stale issues",
      trigger: "stale",
      triggerConfig: { days: 14 },
      actions: [
        {
          type: "comment",
          body: "No changes in two weeks. Is this still happening?",
        },
      ],
    },
  },
];

const ago = (date: Date | string) =>
  `${shortDuration(Date.now() - new Date(date).getTime())} ago`;

function Runs({ rule }: { rule: Automation }) {
  const { workspace } = useWorkspace();
  const runs = useQuery(
    orpc.automations.runs.queryOptions({
      input: { workspaceId: workspace.id, automationId: rule.id },
    })
  );
  if (!runs.data) {
    return <Loader />;
  }
  if (runs.data.length === 0) {
    return (
      <p className="text-muted-foreground px-4 py-3 text-xs">
        It hasn't run yet.
      </p>
    );
  }
  return (
    <ul className="grid border-t text-xs">
      {runs.data.map((run) => (
        <li
          className="flex items-center gap-2 border-b px-4 py-1.5 last:border-b-0"
          key={run.id}
        >
          {run.ok ? (
            <CircleCheckIcon
              aria-label="Done"
              className="size-3.5 text-[var(--delta-good)]"
            />
          ) : (
            <CircleAlertIcon
              aria-label="Failed"
              className="size-3.5 text-[var(--delta-bad)]"
            />
          )}
          <Link
            className="font-mono hover:underline"
            href={{ pathname: `/${workspace.slug}/issue/${run.identifier}` }}
          >
            {run.identifier}
          </Link>
          <span className="min-w-0 flex-1 truncate">{run.title}</span>
          <span
            className={
              run.ok ? "text-muted-foreground" : "text-[var(--delta-bad)]"
            }
          >
            {run.message}
          </span>
          <span className="text-muted-foreground w-16 text-right">
            {ago(run.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function DeleteDialog({
  rule,
  onClose,
}: {
  onClose: () => void;
  rule: Automation;
}) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () =>
      client.automations.delete({ workspaceId: workspace.id, id: rule.id }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.automations.key() });
      toast.success("Automation deleted");
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Dialog onOpenChange={(open) => (open ? null : onClose())} open>
      <DialogContent className="max-w-sm">
        <DialogTitle>Delete “{rule.name}”?</DialogTitle>
        <DialogDescription>
          Its run history goes with it. What it already changed on issues stays.
        </DialogDescription>
        <DialogFooter>
          <Button onClick={onClose} variant="ghost">
            Keep it
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
            variant="destructive"
          >
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RuleCard({ rule, onEdit }: { onEdit: () => void; rule: Automation }) {
  const { workspace, teams, members, labels } = useWorkspace();
  const queryClient = useQueryClient();
  const states = useTeamStates(rule.teamId ?? undefined);
  const [showRuns, setShowRuns] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const names = { teams, members, labels, states: states.data ?? [] };
  const team = teams.find((entry) => entry.id === rule.teamId);
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      client.automations.update({
        workspaceId: workspace.id,
        id: rule.id,
        enabled,
      }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: orpc.automations.key() }),
    onError: (error) => toast.error(error.message),
  });
  return (
    <li className="rounded-lg border">
      <div className="flex items-start gap-3 p-4">
        <Label className="pt-0.5">
          <Checkbox
            aria-label={
              rule.enabled ? `Turn off ${rule.name}` : `Turn on ${rule.name}`
            }
            checked={rule.enabled}
            disabled={toggle.isPending}
            onCheckedChange={(checked) => toggle.mutate(checked)}
          />
        </Label>
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium">{rule.name}</span>
            {rule.enabled ? null : (
              <span className="text-muted-foreground text-xs">Off</span>
            )}
          </div>
          <p className="text-xs">
            {describeTrigger(rule, names)}
            {team ? ` in ${team.name}` : ""}
            {rule.condition ? (
              <>
                {" "}
                and it matches{" "}
                <code className="bg-muted px-1 font-mono">
                  {rule.condition}
                </code>
              </>
            ) : null}
            :
          </p>
          <ul className="text-muted-foreground grid list-inside list-disc text-xs">
            {rule.actions.map((action) => (
              <li key={JSON.stringify(action)}>
                {describeAction(action, names)}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground mt-1 text-xs">
            {rule.runCount === 0
              ? "Hasn't run yet"
              : `Ran ${rule.runCount} ${rule.runCount === 1 ? "time" : "times"}, last ${rule.lastRunAt ? ago(rule.lastRunAt) : ""}`}
            {rule.failedRecently > 0 ? (
              <span className="text-[var(--delta-bad)]">
                {" "}
                · {rule.failedRecently} failed this week
              </span>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button
            aria-expanded={showRuns}
            onClick={() => setShowRuns((value) => !value)}
            size="sm"
            variant="ghost"
          >
            Runs
          </Button>
          <Button onClick={onEdit} size="sm" variant="ghost">
            Edit
          </Button>
          <Button onClick={() => setDeleting(true)} size="sm" variant="ghost">
            Delete
          </Button>
        </div>
      </div>
      {showRuns ? <Runs rule={rule} /> : null}
      {deleting ? (
        <DeleteDialog onClose={() => setDeleting(false)} rule={rule} />
      ) : null}
    </li>
  );
}

export default function AutomationsPage() {
  const { workspace, ready } = useWorkspace();
  const [editor, setEditor] = useState<{
    draft: Draft;
    rule?: Automation;
  } | null>(null);
  const rules = useQuery({
    ...orpc.automations.list.queryOptions({
      input: { workspaceId: workspace.id },
    }),
    enabled: ready,
  });
  let body: React.ReactNode;
  if (rules.error) {
    body = <p className="text-sm">{rules.error.message}</p>;
  } else if (rules.data) {
    body =
      rules.data.length === 0 ? (
        <div className="grid gap-3 rounded-lg border p-6">
          <div className="flex items-center gap-2 text-sm font-medium">
            <ZapIcon className="size-4" /> No automations yet
          </div>
          <p className="text-muted-foreground text-xs">
            Start from an example, then adjust it:
          </p>
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((example) => (
              <Button
                key={example.title}
                onClick={() => setEditor({ draft: example.draft })}
                size="sm"
                variant="outline"
              >
                {example.title}
              </Button>
            ))}
          </div>
        </div>
      ) : (
        <ul className="grid gap-3">
          {rules.data.map((rule) => (
            <RuleCard
              key={rule.id}
              onEdit={() => setEditor({ draft: draftOf(rule), rule })}
              rule={rule}
            />
          ))}
        </ul>
      );
  } else {
    body = <Loader />;
  }
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Automations">
        <Button onClick={() => setEditor({ draft: EMPTY_DRAFT })} size="sm">
          <PlusIcon /> New automation
        </Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-3xl gap-4 p-6">
          <p className="text-muted-foreground text-xs">
            Rules that act on issues by themselves: when something happens (or
            an issue sits unchanged), and the issue matches an optional query,
            track0 does up to five things. Each run is logged below its rule.
          </p>
          {body}
        </div>
      </div>
      {editor ? (
        <AutomationEditor
          editing={editor.rule}
          initial={editor.draft}
          key={editor.rule?.id ?? "new"}
          onClose={() => setEditor(null)}
        />
      ) : null}
    </div>
  );
}
