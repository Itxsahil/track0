"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@track0/ui/components/dialog";
import { Textarea } from "@track0/ui/components/textarea";
import { DiamondIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { AccountMenu } from "@/components/account-menu";
import { useCreateIssue } from "@/components/create-issue-dialog";
import { DatePicker } from "@/components/date-picker";
import { CategoryIssueList } from "@/components/issue-list";
import { AssigneePicker } from "@/components/issue-pickers";
import Loader from "@/components/loader";
import { Markdown } from "@/components/markdown";
import { ModeToggle } from "@/components/mode-toggle";
import { NavTrigger } from "@/components/nav-trigger";
import { ProgressBar } from "@/components/progress-bar";
import { ProjectStatusPicker, TeamsPicker } from "@/components/project-pickers";
import { formatDay } from "@/lib/projects";
import type { Milestone, ProjectDetail } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type ProjectUpdate = Omit<
  Parameters<typeof client.projects.update>[0],
  "workspaceId" | "projectId"
>;

function useUpdateProject(projectId: string) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (fields: ProjectUpdate) =>
      client.projects.update({
        workspaceId: workspace.id,
        projectId,
        ...fields,
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: orpc.projects.key() }),
    onError: (error) => toast.error(error.message),
  });
}

function EditableName({ project }: { project: ProjectDetail }) {
  const update = useUpdateProject(project.id);
  const [name, setName] = useState(project.name);
  const save = () => {
    const next = name.trim();
    if (next && next !== project.name) {
      update.mutate({ name: next });
    } else {
      setName(project.name);
    }
  };
  return (
    <input
      aria-label="Project name"
      className="w-full bg-transparent text-2xl font-semibold tracking-tight outline-none"
      onBlur={save}
      onChange={(event) => setName(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          setName(project.name);
        }
      }}
      value={name}
    />
  );
}

function Description({ project }: { project: ProjectDetail }) {
  const update = useUpdateProject(project.id);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(project.description ?? "");
  const save = () => {
    const next = draft.trim() || null;
    if (next !== project.description) {
      update.mutate({ description: next });
    }
    setEditing(false);
  };
  if (editing) {
    return (
      <div className="grid grid-cols-1 gap-2">
        <Textarea
          aria-label="Description"
          autoFocus
          className="min-h-32 font-mono text-xs"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              save();
            }
            if (event.key === "Escape") {
              setDraft(project.description ?? "");
              setEditing(false);
            }
          }}
          placeholder="What is this project for? (Markdown)"
          value={draft}
        />
        <div className="flex justify-end gap-2">
          <Button onClick={() => setEditing(false)} size="sm" variant="ghost">
            Cancel
          </Button>
          <Button onClick={save} size="sm">
            Save
          </Button>
        </div>
      </div>
    );
  }
  return (
    <button
      aria-label="Edit description"
      className="hover:bg-muted/40 -mx-2 block w-[calc(100%+1rem)] px-2 py-1 text-left"
      onClick={() => {
        setDraft(project.description ?? "");
        setEditing(true);
      }}
      type="button"
    >
      {project.description ? (
        <Markdown>{project.description}</Markdown>
      ) : (
        <span className="text-muted-foreground text-sm">
          Add a description…
        </span>
      )}
    </button>
  );
}

function MilestoneRow({ milestone }: { milestone: Milestone }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState(milestone.name);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: orpc.projects.key() });
    queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
  };
  const update = useMutation({
    mutationFn: (fields: { name?: string; targetDate?: string | null }) =>
      client.projects.updateMilestone({
        workspaceId: workspace.id,
        milestoneId: milestone.id,
        ...fields,
      }),
    onSettled: refresh,
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () =>
      client.projects.deleteMilestone({
        workspaceId: workspace.id,
        milestoneId: milestone.id,
      }),
    onSettled: refresh,
    onError: (error) => toast.error(error.message),
  });
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-3 border-b px-4 py-2 text-sm md:grid-cols-[1fr_9rem_10rem_auto]">
      <span className="flex min-w-0 items-center gap-2">
        <DiamondIcon className="text-muted-foreground size-3.5 shrink-0" />
        <input
          aria-label="Milestone name"
          className="min-w-0 flex-1 bg-transparent outline-none"
          onBlur={() => {
            const next = name.trim();
            if (next && next !== milestone.name) {
              update.mutate({ name: next });
            } else {
              setName(milestone.name);
            }
          }}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.currentTarget.blur();
            }
          }}
          value={name}
        />
      </span>
      <DatePicker
        label="Milestone target date"
        onChange={(targetDate) => update.mutate({ targetDate })}
        placeholder="No target"
        value={milestone.targetDate}
      />
      <ProgressBar counts={milestone} />
      <Button
        aria-label={`Delete milestone ${milestone.name}`}
        onClick={() => remove.mutate()}
        size="icon-xs"
        variant="ghost"
      >
        <XIcon />
      </Button>
    </div>
  );
}

function Milestones({ project }: { project: ProjectDetail }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const add = useMutation({
    mutationFn: () =>
      client.projects.createMilestone({
        workspaceId: workspace.id,
        projectId: project.id,
        name: name.trim(),
      }),
    onSuccess: () => {
      setName("");
      queryClient.invalidateQueries({ queryKey: orpc.projects.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <section className="grid grid-cols-1 gap-2">
      <h2 className="text-sm font-medium">Milestones</h2>
      <div className="-mx-4 border-t md:-mx-6">
        {project.milestones.map((milestone) => (
          <MilestoneRow
            // Remount on rename elsewhere so the input shows the new name.
            key={`${milestone.id}:${milestone.name}`}
            milestone={milestone}
          />
        ))}
        <form
          className="flex items-center gap-2 px-4 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) {
              add.mutate();
            }
          }}
        >
          <PlusIcon className="text-muted-foreground size-3.5" />
          <input
            aria-label="New milestone"
            className="placeholder:text-muted-foreground flex-1 bg-transparent text-sm outline-none"
            maxLength={200}
            onChange={(event) => setName(event.target.value)}
            placeholder="Add a milestone and press Enter"
            value={name}
          />
        </form>
      </div>
    </section>
  );
}

function ProjectIssues({ project }: { project: ProjectDetail }) {
  const { workspace } = useWorkspace();
  const { open } = useCreateIssue();
  const issues = useQuery(
    orpc.issues.list.queryOptions({
      input: { workspaceId: workspace.id, projectId: project.id, limit: 1000 },
    })
  );
  return (
    <section className="grid grid-cols-1 gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">Issues</h2>
        <Button
          className="ml-auto"
          onClick={() =>
            open({ teamId: project.teamIds[0], projectId: project.id })
          }
          size="sm"
          variant="ghost"
        >
          <PlusIcon /> New issue
        </Button>
      </div>
      <div className="-mx-4 border-t md:-mx-6">
        {issues.data ? <CategoryIssueList issues={issues.data} /> : <Loader />}
      </div>
    </section>
  );
}

function DeleteProjectButton({ project }: { project: ProjectDetail }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      client.projects.delete({
        workspaceId: workspace.id,
        projectId: project.id,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.projects.key() });
      queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
      router.push(`/${workspace.slug}/projects`);
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={<Button size="sm" variant="ghost" />}>
        <Trash2Icon /> Delete project
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogTitle>Delete {project.name}?</DialogTitle>
        <DialogDescription>
          Its issues stay in their teams but leave the project. Milestones are
          deleted.
        </DialogDescription>
        <DialogFooter>
          <Button onClick={() => setOpen(false)} variant="ghost">
            Keep it
          </Button>
          <Button
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
            variant="destructive"
          >
            Delete project
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Property({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-8 grid-cols-[6rem_1fr] items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Properties({ project }: { project: ProjectDetail }) {
  const update = useUpdateProject(project.id);
  return (
    <aside className="bg-muted/30 grid content-start gap-2 border-t p-4 md:p-5 lg:border-t-0 lg:border-l">
      <Property label="Status">
        <ProjectStatusPicker
          onChange={(status) => update.mutate({ status })}
          status={project.status}
        />
      </Property>
      <Property label="Lead">
        <AssigneePicker
          assigneeId={project.leadId}
          emptyLabel="No lead"
          look="full"
          onChange={(leadId) => update.mutate({ leadId })}
          role="Lead"
        />
      </Property>
      <Property label="Teams">
        <TeamsPicker
          onChange={(teamIds) => update.mutate({ teamIds })}
          teamIds={project.teamIds}
        />
      </Property>
      <Property label="Start date">
        <DatePicker
          label="Start date"
          onChange={(startDate) => update.mutate({ startDate })}
          placeholder="No start date"
          value={project.startDate}
        />
      </Property>
      <Property label="Target date">
        <DatePicker
          label="Target date"
          onChange={(targetDate) => update.mutate({ targetDate })}
          placeholder="No target date"
          value={project.targetDate}
        />
      </Property>
      <Property label="Progress">
        <ProgressBar counts={project} />
      </Property>
      <div className="border-t pt-3">
        <DeleteProjectButton project={project} />
      </div>
    </aside>
  );
}

export default function ProjectPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { workspace } = useWorkspace();
  const project = useQuery(
    orpc.projects.get.queryOptions({
      input: { workspaceId: workspace.id, projectId },
    })
  );
  const { data } = project;
  if (!data) {
    return project.isError ? (
      <p className="p-8 text-sm">This project wasn't found.</p>
    ) : (
      <Loader />
    );
  }
  return (
    <div className="flex min-h-full flex-col">
      <header className="bg-background sticky top-0 z-10 flex h-14 shrink-0 items-center gap-1.5 border-b px-4 text-sm md:px-6">
        <NavTrigger />
        <Link
          className="text-muted-foreground hover:text-foreground"
          href={{ pathname: `/${workspace.slug}/projects` }}
        >
          Projects
        </Link>
        <span className="text-muted-foreground">›</span>
        <span className="truncate font-medium">{data.name}</span>
        <div className="ml-auto flex items-center gap-1">
          {data.targetDate ? (
            <span className="text-muted-foreground mr-2 text-xs">
              Target {formatDay(data.targetDate)}
            </span>
          ) : null}
          <ModeToggle />
          <AccountMenu />
        </div>
      </header>
      {/* The properties sit beside the content, or under it on narrow screens. */}
      <div className="grid flex-1 grid-cols-1 lg:grid-cols-[1fr_18rem]">
        <div className="min-w-0">
          {/* One shrinkable column, so long content can't push the page wider than a phone. */}
          <div className="mx-auto grid max-w-3xl grid-cols-1 gap-8 px-4 py-6 md:px-6 md:py-8">
            <div className="grid grid-cols-1 gap-2">
              <EditableName key={data.name} project={data} />
              <Description key={data.description ?? ""} project={data} />
            </div>
            <Milestones project={data} />
            <ProjectIssues project={data} />
          </div>
        </div>
        <Properties project={data} />
      </div>
    </div>
  );
}
