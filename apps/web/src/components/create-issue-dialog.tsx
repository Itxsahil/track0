"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@track0/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { CornerDownRightIcon } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { createContext, use, useEffect, useState } from "react";
import { toast } from "sonner";

import {
  AssigneePicker,
  CyclePicker,
  LabelPicker,
  PriorityPicker,
  StatePicker,
} from "@/components/issue-pickers";
import { ProjectPicker } from "@/components/project-pickers";
import { RichTextEditor } from "@/components/rich-text-editor";
import { isTypingTarget } from "@/lib/keyboard";
import { useProjects } from "@/lib/projects";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

export interface CreateIssueDefaults {
  assigneeId?: string | null;
  cycleId?: string | null;
  /** Set when adding a sub-issue: shown in the dialog and linked on create. */
  parent?: { id: string; identifier: string; title: string };
  projectId?: string | null;
  stateId?: string;
  teamId?: string;
}

interface CreateIssueContextValue {
  open: (defaults?: CreateIssueDefaults) => void;
}

const CreateIssueContext = createContext<CreateIssueContextValue | null>(null);

export function useCreateIssue(): CreateIssueContextValue {
  const value = use(CreateIssueContext);
  if (!value) {
    throw new Error("useCreateIssue must be used inside CreateIssueProvider");
  }
  return value;
}

/** "Sub-issue of ENG-12 Title", under the dialog's heading. */
function ParentLine({
  parent,
}: {
  parent: NonNullable<CreateIssueDefaults["parent"]>;
}) {
  return (
    <p className="text-muted-foreground -mt-2 flex min-w-0 items-center gap-1.5 text-xs">
      <CornerDownRightIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="shrink-0">Sub-issue of</span>
      <span className="text-foreground shrink-0 font-mono">
        {parent.identifier}
      </span>
      <span className="truncate">{parent.title}</span>
    </p>
  );
}

function CreateIssueForm({
  defaults,
  onDone,
}: {
  defaults: CreateIssueDefaults;
  onDone: () => void;
}) {
  const { workspace, teams, me, members } = useWorkspace();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [teamId, setTeamId] = useState(defaults.teamId ?? teams[0]?.id ?? "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState(0);
  const [assigneeId, setAssigneeId] = useState<string | null>(
    defaults.assigneeId ?? null
  );
  const [labelIds, setLabelIds] = useState<string[]>([]);
  const [cycleId, setCycleId] = useState<string | null>(
    defaults.cycleId ?? null
  );
  const [projectId, setProjectId] = useState<string | null>(
    defaults.projectId ?? null
  );
  const [chosenStateId, setChosenStateId] = useState(defaults.stateId);
  const states = useTeamStates(teamId);
  const projects = useProjects();
  const team = teams.find((entry) => entry.id === teamId);

  // With triage on, issues filed without a status (and all of a guest's)
  // wait in the team's queue.
  const myRole = members.find((member) => member.id === me.id)?.role ?? "";
  const isGuest = myRole.startsWith("guest");
  const toTriage = Boolean(team?.triageEnabled && (!chosenStateId || isGuest));
  // Members of a team with triage on can send the issue there by choice.
  const triageChoice =
    team?.triageEnabled && !isGuest
      ? { selected: toTriage, onSelect: () => setChosenStateId(undefined) }
      : undefined;
  // Until a state is picked, show where the server will put the issue.
  const state =
    states.data?.find((entry) => entry.id === chosenStateId) ??
    states.data?.find((entry) => entry.category === "backlog") ??
    states.data?.[0];

  const create = useMutation({
    mutationFn: async () => {
      const created = await client.issues.create({
        workspaceId: workspace.id,
        teamId,
        title: title.trim(),
        description: description.trim() || null,
        priority,
        assigneeId,
        stateId: chosenStateId,
        parentId: defaults.parent?.id,
        cycleId,
        projectId,
      });
      if (labelIds.length > 0) {
        await client.issues.setLabels({
          workspaceId: workspace.id,
          issueId: created.id,
          labelIds,
        });
      }
      return created;
    },
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
      toast.success(
        created.inTriage
          ? `${created.identifier} created in triage`
          : `${created.identifier} created`,
        {
          action: {
            label: "Open",
            onClick: () =>
              router.push(`/${workspace.slug}/issue/${created.identifier}`),
          },
        }
      );
      onDone();
    },
    onError: (error) => toast.error(error.message),
  });

  const canSubmit = Boolean(teamId && title.trim()) && !create.isPending;
  const submit = () => {
    if (canSubmit) {
      create.mutate();
    }
  };

  if (teams.length === 0) {
    return <p className="text-sm">Create a team first, from the sidebar.</p>;
  }

  // ⌘/Ctrl + Enter creates the issue from either text field.
  const submitOnModEnter = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className="flex items-center gap-2 text-xs">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="xs" variant="outline" />}>
            {team?.key ?? "Team"}
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuRadioGroup
              onValueChange={(value) => {
                setTeamId(String(value));
                setChosenStateId(undefined);
                setLabelIds([]);
                setCycleId(null);
                // Keep the project only if the new team is part of it.
                setProjectId((current) =>
                  current &&
                  projects.data
                    ?.find((project) => project.id === current)
                    ?.teamIds.includes(String(value))
                    ? current
                    : null
                );
              }}
              value={teamId}
            >
              {teams.map((entry) => (
                <DropdownMenuRadioItem key={entry.id} value={entry.id}>
                  {entry.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <DialogTitle>
          {defaults.parent ? "New sub-issue" : "New issue"}
        </DialogTitle>
      </div>
      {defaults.parent ? <ParentLine parent={defaults.parent} /> : null}

      <input
        aria-label="Issue title"
        autoFocus
        className="placeholder:text-muted-foreground bg-transparent text-lg font-semibold tracking-tight outline-none"
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={submitOnModEnter}
        placeholder="Issue title"
        value={title}
      />
      <RichTextEditor
        ariaLabel="Description"
        // A long description or tall images scroll inside the editor, so
        // the dialog stays on screen with Create in view.
        contentClassName="max-h-[min(22rem,40dvh)] overflow-y-auto"
        onChange={setDescription}
        onSubmit={submit}
        placeholder="Add a description…"
        value=""
      />

      <div className="flex flex-wrap items-center gap-1">
        {state ? (
          <StatePicker
            category={state.category}
            look="full"
            onChange={(next) => setChosenStateId(next.id)}
            stateId={state.id}
            stateName={toTriage ? "Triage" : state.name}
            teamId={teamId}
            triage={triageChoice}
          />
        ) : null}
        <PriorityPicker
          look="full"
          onChange={setPriority}
          priority={priority}
        />
        <AssigneePicker
          assigneeId={assigneeId}
          look="full"
          onChange={setAssigneeId}
        />
        <LabelPicker
          labelIds={labelIds}
          look="full"
          onChange={setLabelIds}
          teamId={teamId}
        />
        <CyclePicker
          cycleId={cycleId}
          look="full"
          onChange={setCycleId}
          teamId={teamId}
        />
        <ProjectPicker
          look="full"
          onChange={setProjectId}
          projectId={projectId}
          teamId={teamId}
        />
      </div>

      <DialogFooter className="bg-muted/50 -mx-6 -mb-6 rounded-b-xl border-t px-6 py-3">
        <span className="text-muted-foreground mr-auto hidden text-xs sm:inline">
          ⌘/Ctrl + Enter to create
        </span>
        <Button disabled={!canSubmit} type="submit">
          {create.isPending ? "Creating…" : "Create issue"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * The team the current page belongs to: a team page's own team, or the
 * team of the issue an issue page shows.
 */
function pageTeamKey(params: { identifier?: string; teamKey?: string }) {
  if (params.teamKey) {
    return params.teamKey;
  }
  // An identifier such as ENG-142; team keys never contain a dash.
  const [key, number] = (params.identifier ?? "").split("-");
  return number ? key?.toUpperCase() : undefined;
}

export function CreateIssueProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { teams } = useWorkspace();
  const params = useParams<{ identifier?: string; teamKey?: string }>();
  const [defaults, setDefaults] = useState<CreateIssueDefaults | null>(null);

  // On a team page or one of its issues, new issues default to that team.
  const teamKey = pageTeamKey(params);
  const pageTeamId = teams.find((team) => team.key === teamKey)?.id;
  const open = (next: CreateIssueDefaults = {}) =>
    setDefaults({ teamId: pageTeamId, ...next });

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key === "c" &&
        !(event.metaKey || event.ctrlKey || event.altKey) &&
        !isTypingTarget(event.target)
      ) {
        event.preventDefault();
        setDefaults({ teamId: pageTeamId });
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [pageTeamId]);

  return (
    <CreateIssueContext value={{ open }}>
      {children}
      <Dialog
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            setDefaults(null);
          }
        }}
        open={defaults !== null}
      >
        <DialogContent className="max-w-2xl">
          {defaults ? (
            <CreateIssueForm
              defaults={defaults}
              onDone={() => setDefaults(null)}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </CreateIssueContext>
  );
}
