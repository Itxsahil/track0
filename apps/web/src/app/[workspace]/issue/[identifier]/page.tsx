"use client";

import { ORPCError } from "@orpc/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BellIcon,
  BellOffIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { AccountMenu } from "@/components/account-menu";
import { useCurrentIssue } from "@/components/command-menu";
import type { CreateIssueDefaults } from "@/components/create-issue-dialog";
import { useCreateIssue } from "@/components/create-issue-dialog";
import { CustomFieldProperties } from "@/components/custom-field-properties";
import { DatePicker } from "@/components/date-picker";
import { IssueActivityFeed } from "@/components/issue-activity";
import {
  AssigneePicker,
  CyclePicker,
  LabelPicker,
  PriorityPicker,
  StatePicker,
} from "@/components/issue-pickers";
import { IssuePullRequests } from "@/components/issue-pull-requests";
import { IssueRelations } from "@/components/issue-relations";
import { IssueRow } from "@/components/issue-row";
import Loader from "@/components/loader";
import { Markdown } from "@/components/markdown";
import { ModeToggle } from "@/components/mode-toggle";
import { NavTrigger } from "@/components/nav-trigger";
import { MilestonePicker, ProjectPicker } from "@/components/project-pickers";
import { Property } from "@/components/property";
import { RichTextEditor } from "@/components/rich-text-editor";
import { SlaBadge } from "@/components/sla-badge";
import { useTeamCycles } from "@/lib/cycles";
import {
  useArchiveIssue,
  useSetIssueLabels,
  useUpdateIssue,
} from "@/lib/issue-mutations";
import { bySortOrder } from "@/lib/issue-order";
import { useProject } from "@/lib/projects";
import {
  useSyncedIssue,
  useSyncedIssueById,
  useSyncedSubIssues,
} from "@/lib/synced-issues";
import type { Issue, IssueDetail, Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { useSyncEnabled } from "@/lib/zero";
import { client, orpc } from "@/utils/orpc";

function EditableTitle({ issue }: { issue: Issue }) {
  const update = useUpdateIssue();
  const [title, setTitle] = useState(issue.title);
  const save = () => {
    const next = title.trim();
    if (next && next !== issue.title) {
      update.mutate({ input: { issueId: issue.id, title: next } });
    } else {
      setTitle(issue.title);
    }
  };
  return (
    <input
      aria-label="Title"
      className="w-full bg-transparent text-2xl font-semibold tracking-tight outline-none"
      onBlur={save}
      onChange={(event) => setTitle(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          setTitle(issue.title);
        }
      }}
      value={title}
    />
  );
}

function Description({ issue }: { issue: Issue }) {
  const update = useUpdateIssue();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(issue.description ?? "");
  const save = () => {
    const next = draft.trim() || null;
    if (next !== issue.description) {
      update.mutate({ input: { issueId: issue.id, description: next } });
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <div className="grid grid-cols-1 gap-2">
        <RichTextEditor
          ariaLabel="Description"
          autoFocus
          contentClassName="min-h-40"
          onCancel={() => {
            setDraft(issue.description ?? "");
            setEditing(false);
          }}
          onChange={setDraft}
          onSubmit={save}
          placeholder="Describe the issue…"
          value={issue.description ?? ""}
        />
        <div className="flex items-center justify-end gap-2">
          <span className="text-muted-foreground mr-auto text-xs">
            ⌘/Ctrl + Enter to save, Esc to cancel
          </span>
          <Button
            onClick={() => {
              setDraft(issue.description ?? "");
              setEditing(false);
            }}
            size="sm"
            variant="ghost"
          >
            Cancel
          </Button>
          <Button onClick={save} size="sm">
            Save
          </Button>
        </div>
      </div>
    );
  }
  const startEditing = () => {
    setDraft(issue.description ?? "");
    setEditing(true);
  };
  if (!issue.description) {
    return (
      <button
        className="hover:bg-muted/50 text-muted-foreground -mx-2 block w-[calc(100%+1rem)] rounded-md px-2 py-1 text-left text-sm transition-colors"
        onClick={startEditing}
        type="button"
      >
        Add a description…
      </button>
    );
  }
  // The edit button lies behind the text, so a click on the text edits
  // it, while links, images and videos (which a button can't contain)
  // catch their own clicks.
  return (
    <div className="hover:bg-muted/50 relative -mx-2 rounded-md px-2 py-1 transition-colors">
      <button
        aria-label="Edit description"
        className="focus-visible:ring-ring/50 absolute inset-0 rounded-md outline-none focus-visible:ring-3"
        onClick={startEditing}
        type="button"
      />
      <div className="pointer-events-none relative [&_a]:pointer-events-auto [&_video]:pointer-events-auto">
        <Markdown>{issue.description}</Markdown>
      </div>
    </div>
  );
}

/**
 * A new sub-issue starts in its parent's team, project and cycle, and in
 * its parent's status while that's still open, so it skips triage and
 * sits beside its parent on the board. Priority, assignee and labels are
 * left for the sub-issue's own work.
 */
function subIssueDefaults(issue: Issue): CreateIssueDefaults {
  const stillOpen =
    issue.stateCategory !== "completed" && issue.stateCategory !== "canceled";
  return {
    teamId: issue.teamId,
    parent: { id: issue.id, identifier: issue.identifier, title: issue.title },
    stateId: stillOpen ? issue.stateId : undefined,
    projectId: issue.projectId,
    cycleId: issue.cycleId,
  };
}

function SubIssueRows({ issues }: { issues: Issue[] }) {
  if (issues.length === 0) {
    return null;
  }
  return (
    <div className="-mx-4 border-t md:-mx-6">
      {issues.map((child) => (
        <IssueRow issue={child} key={child.id} />
      ))}
    </div>
  );
}

function ApiSubIssues({ issue }: { issue: Issue }) {
  const { workspace } = useWorkspace();
  const children = useQuery(
    orpc.issues.list.queryOptions({
      input: { workspaceId: workspace.id, parentId: issue.id },
    })
  );
  return <SubIssueRows issues={[...(children.data ?? [])].sort(bySortOrder)} />;
}

function SyncedSubIssues({ issue }: { issue: Issue }) {
  const { workspace } = useWorkspace();
  return <SubIssueRows issues={useSyncedSubIssues(workspace.id, issue.id)} />;
}

function SubIssues({ issue }: { issue: Issue }) {
  const { open } = useCreateIssue();
  const synced = useSyncEnabled();
  return (
    <section className="grid grid-cols-1 gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">Sub-issues</h2>
        {issue.subIssueCount > 0 && (
          <span className="text-muted-foreground text-xs">
            {issue.subIssueDoneCount}/{issue.subIssueCount} done
          </span>
        )}
        <Button
          className="ml-auto"
          onClick={() => open(subIssueDefaults(issue))}
          size="sm"
          variant="ghost"
        >
          <PlusIcon /> Add sub-issue
        </Button>
      </div>
      {synced ? (
        <SyncedSubIssues issue={issue} />
      ) : (
        <ApiSubIssues issue={issue} />
      )}
    </section>
  );
}

function ParentLink({ issue, parent }: { issue: Issue; parent: Issue }) {
  const { workspace } = useWorkspace();
  const update = useUpdateIssue();
  return (
    <div className="text-muted-foreground flex items-center gap-1 text-xs">
      Sub-issue of
      <Link
        className="text-foreground hover:underline"
        href={{
          pathname: `/${workspace.slug}/issue/${parent.identifier}`,
        }}
      >
        {parent.identifier} {parent.title}
      </Link>
      <Button
        aria-label="Remove parent issue"
        onClick={() =>
          update.mutate({ input: { issueId: issue.id, parentId: null } })
        }
        size="icon-xs"
        variant="ghost"
      >
        <XIcon />
      </Button>
    </div>
  );
}

function ApiParent({ issue, parentId }: { issue: Issue; parentId: string }) {
  const { workspace } = useWorkspace();
  const parent = useQuery(
    orpc.issues.getById.queryOptions({
      input: { workspaceId: workspace.id, issueId: parentId },
    })
  );
  return parent.data ? <ParentLink issue={issue} parent={parent.data} /> : null;
}

function SyncedParent({ issue, parentId }: { issue: Issue; parentId: string }) {
  const { workspace } = useWorkspace();
  const parent = useSyncedIssueById(workspace.id, parentId);
  if (parent.issue) {
    return <ParentLink issue={issue} parent={parent.issue} />;
  }
  // An archived parent doesn't sync, but the API still has it.
  return parent.settled ? (
    <ApiParent issue={issue} parentId={parentId} />
  ) : null;
}

/** "Sub-issue of ENG-1 …", for issues that have a parent. */
function Parent({ issue }: { issue: Issue }) {
  const synced = useSyncEnabled();
  if (!issue.parentId) {
    return null;
  }
  return synced ? (
    <SyncedParent issue={issue} parentId={issue.parentId} />
  ) : (
    <ApiParent issue={issue} parentId={issue.parentId} />
  );
}

/** The milestone row, shown when the issue's project has milestones. */
function MilestoneProperty({ issue }: { issue: Issue }) {
  const update = useUpdateIssue();
  const project = useProject(issue.projectId);
  if (!project.data?.milestones.length) {
    return null;
  }
  return (
    <Property label="Milestone">
      <MilestonePicker
        milestoneId={issue.milestoneId}
        onChange={(milestoneId) =>
          update.mutate({ input: { issueId: issue.id, milestoneId } })
        }
        projectId={issue.projectId}
      />
    </Property>
  );
}

/** The cycle row, hidden for teams that don't use cycles. */
function CycleProperty({ issue }: { issue: Issue }) {
  const update = useUpdateIssue();
  const cycles = useTeamCycles(issue.teamId);
  const hasOpen = (cycles.data ?? []).some(
    (cycle) => cycle.status !== "completed"
  );
  if (!(hasOpen || issue.cycleId)) {
    return null;
  }
  return (
    <Property label="Cycle">
      <CyclePicker
        cycleId={issue.cycleId}
        look="full"
        onChange={(cycleId) =>
          update.mutate({ input: { issueId: issue.id, cycleId } })
        }
        teamId={issue.teamId}
      />
    </Property>
  );
}

/** Opt in or out of notifications about this issue. */
function SubscribeButton({ issue }: { issue: Issue }) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const input = { workspaceId: workspace.id, issueId: issue.id };
  const subscription = useQuery(
    orpc.notifications.subscription.queryOptions({ input })
  );
  const toggle = useMutation({
    mutationFn: (next: boolean) =>
      client.notifications.setSubscribed({ ...input, subscribed: next }),
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: orpc.notifications.subscription.key({ input }),
      }),
    onError: (error) => toast.error(error.message),
  });
  const subscribed = subscription.data?.subscribed ?? false;
  return (
    <Button
      disabled={!subscription.data || toggle.isPending}
      onClick={() => toggle.mutate(!subscribed)}
      size="sm"
      variant="ghost"
    >
      {subscribed ? <BellOffIcon /> : <BellIcon />}
      {subscribed ? "Unsubscribe" : "Subscribe"}
    </Button>
  );
}

function Properties({
  issue,
  fieldValues,
}: {
  issue: Issue;
  fieldValues: IssueDetail["fieldValues"] | undefined;
}) {
  const update = useUpdateIssue();
  const setLabels = useSetIssueLabels();
  const archive = useArchiveIssue();
  return (
    <aside className="bg-muted/30 grid content-start gap-2 border-t p-4 md:p-5 lg:border-t-0 lg:border-l">
      <Property label="Status">
        <StatePicker
          category={issue.stateCategory}
          look="full"
          onChange={(state) =>
            update.mutate({
              input: { issueId: issue.id, stateId: state.id },
              optimistic: {
                stateName: state.name,
                stateCategory: state.category,
              },
            })
          }
          stateId={issue.stateId}
          stateName={issue.stateName}
          teamId={issue.teamId}
        />
      </Property>
      <Property label="Priority">
        <PriorityPicker
          look="full"
          onChange={(priority) =>
            update.mutate({ input: { issueId: issue.id, priority } })
          }
          priority={issue.priority}
        />
      </Property>
      <Property label="Assignee">
        <AssigneePicker
          assigneeId={issue.assigneeId}
          look="full"
          onChange={(assigneeId) =>
            update.mutate({ input: { issueId: issue.id, assigneeId } })
          }
        />
      </Property>
      <Property label="Labels">
        <LabelPicker
          labelIds={issue.labelIds}
          look="full"
          onChange={(labelIds) =>
            setLabels.mutate({ input: { issueId: issue.id, labelIds } })
          }
          teamId={issue.teamId}
        />
      </Property>
      <Property label="Project">
        <ProjectPicker
          look="full"
          onChange={(projectId) =>
            update.mutate({ input: { issueId: issue.id, projectId } })
          }
          projectId={issue.projectId}
          teamId={issue.teamId}
        />
      </Property>
      {issue.projectId ? <MilestoneProperty issue={issue} /> : null}
      <CycleProperty issue={issue} />
      <Property label="Due date">
        <DatePicker
          label="Due date"
          onChange={(dueDate) =>
            update.mutate({ input: { issueId: issue.id, dueDate } })
          }
          placeholder="No due date"
          value={issue.dueDate}
        />
      </Property>
      {issue.slaDueAt ? (
        <Property label="SLA">
          <SlaBadge issue={issue} showFinished />
        </Property>
      ) : null}
      <CustomFieldProperties fieldValues={fieldValues} issue={issue} />
      <div className="grid justify-items-start gap-1 border-t pt-3">
        <SubscribeButton issue={issue} />
        <Button
          onClick={() =>
            archive.mutate({
              input: { issueId: issue.id, archived: !issue.archivedAt },
            })
          }
          size="sm"
          variant="ghost"
        >
          {issue.archivedAt ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
          {issue.archivedAt ? "Restore issue" : "Archive issue"}
        </Button>
      </div>
    </aside>
  );
}

/**
 * The issue page. `synced` is Zero's copy, shown at once; the API adds the
 * custom field values, and the whole issue when there's no such copy.
 */
function IssueContent({
  identifier,
  synced,
}: {
  identifier: string;
  synced?: Issue;
}) {
  const { workspace, teams, fieldsReady } = useWorkspace();
  const issue = useQuery(
    orpc.issues.get.queryOptions({
      input: { workspaceId: workspace.id, identifier },
    })
  );
  // A refetch that says "not found" (deleted, or no longer yours to see)
  // beats the copy loaded earlier. Other failures keep showing that copy.
  const gone =
    issue.error instanceof ORPCError && issue.error.code === "NOT_FOUND";
  const data = gone ? undefined : (synced ?? issue.data);
  // Lets S / A / P change this issue from anywhere on the page.
  useCurrentIssue(data);

  if (!data) {
    return issue.isError ? (
      <p className="p-8 text-sm">Issue {identifier} wasn't found.</p>
    ) : (
      <Loader />
    );
  }
  // Both load at the same time; waiting keeps the sidebar from growing late.
  if (!fieldsReady) {
    return <Loader />;
  }
  const team = teams.find((entry) => entry.id === data.teamId);

  return (
    <div className="flex min-h-full flex-col">
      <header className="bg-background sticky top-0 z-10 flex h-14 shrink-0 items-center gap-1.5 border-b px-4 text-sm md:px-6">
        <NavTrigger />
        {team ? (
          <Link
            className="text-muted-foreground hover:text-foreground min-w-0 truncate"
            href={{ pathname: `/${workspace.slug}/team/${team.key}` }}
          >
            {team.name}
          </Link>
        ) : null}
        <span className="text-muted-foreground">›</span>
        <span className="font-medium tabular-nums">{data.identifier}</span>
        {data.archivedAt ? (
          <span className="bg-muted ml-2 rounded-full px-2 py-0.5 text-xs font-medium">
            Archived
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <ModeToggle />
          <AccountMenu />
        </div>
      </header>
      {/* The properties sit beside the content, or under it on narrow screens. */}
      <div className="grid flex-1 grid-cols-1 lg:grid-cols-[1fr_18rem]">
        <div className="min-w-0">
          <div className="mx-auto grid max-w-3xl grid-cols-1 gap-8 px-4 py-6 md:px-6 md:py-8">
            <div className="grid grid-cols-1 gap-2">
              <Parent issue={data} />
              {/* key: start fresh when another tab changes the title. */}
              <EditableTitle issue={data} key={data.title} />
              <Description issue={data} key={data.description ?? ""} />
            </div>
            <SubIssues issue={data} />
            <IssueRelations issue={data} />
            <IssuePullRequests issue={data} />
            <IssueActivityFeed issue={data} />
          </div>
        </div>
        <Properties fieldValues={issue.data?.fieldValues} issue={data} />
      </div>
    </div>
  );
}

function SyncedIssueContent({
  identifier,
  team,
  number,
}: {
  identifier: string;
  team: Team;
  number: number;
}) {
  const { workspace } = useWorkspace();
  const synced = useSyncedIssue(workspace.id, team.id, number);
  return <IssueContent identifier={identifier} synced={synced} />;
}

export default function IssuePage() {
  const { identifier } = useParams<{ identifier: string }>();
  const { teams } = useWorkspace();
  const syncEnabled = useSyncEnabled();
  // "ENG-142" is number 142 in team ENG.
  const [key = "", digits = ""] = identifier.split("-");
  const number = Number(digits);
  const team = teams.find((entry) => entry.key === key.toUpperCase());
  if (syncEnabled && team && Number.isInteger(number) && number > 0) {
    return (
      <SyncedIssueContent identifier={identifier} number={number} team={team} />
    );
  }
  return <IssueContent identifier={identifier} />;
}
