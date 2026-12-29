"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Input } from "@track0/ui/components/input";
import {
  KanbanIcon,
  ListIcon,
  MoreHorizontalIcon,
  SaveIcon,
} from "lucide-react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";

import { IssueBoard } from "@/components/issue-board";
import { IssueFilterBar, useIssueFilters } from "@/components/issue-filters";
import { CategoryIssueList, TeamIssueList } from "@/components/issue-list";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import type { SavedView, Team } from "@/lib/types";
import { useViews, viewQueryFrom } from "@/lib/views";
import { useTeamStates, useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type ViewChanges = Omit<
  Parameters<typeof client.views.update>[0],
  "workspaceId" | "viewId"
>;

function useViewActions(view: SavedView) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const router = useRouter();
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.views.key() });
  const update = useMutation({
    mutationFn: (changes: ViewChanges) =>
      client.views.update({
        workspaceId: workspace.id,
        viewId: view.id,
        ...changes,
      }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () =>
      client.views.delete({ workspaceId: workspace.id, viewId: view.id }),
    onSuccess: () => {
      refresh();
      router.push(`/${workspace.slug}/my-issues`);
    },
    onError: (error) => toast.error(error.message),
  });
  return { update, remove };
}

function RenameDialog({
  view,
  open,
  onOpenChange,
}: {
  view: SavedView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { update } = useViewActions(view);
  const [name, setName] = useState(view.name);
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-sm">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const next = name.trim();
            if (next && next !== view.name) {
              update.mutate({ name: next });
            }
            onOpenChange(false);
          }}
        >
          <DialogTitle>Rename view</DialogTitle>
          <Input
            aria-label="View name"
            autoFocus
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            value={name}
          />
          <DialogFooter>
            <Button disabled={!name.trim()} type="submit">
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ViewMenu({ view }: { view: SavedView }) {
  const { update, remove } = useViewActions(view);
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      {renaming ? (
        <RenameDialog onOpenChange={setRenaming} open={renaming} view={view} />
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button aria-label="View options" size="icon-sm" variant="ghost" />
          }
        >
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="min-w-48">
          <DropdownMenuItem onClick={() => setRenaming(true)}>
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => update.mutate({ shared: !view.shared })}
          >
            {view.shared ? "Make private" : "Share with workspace"}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => remove.mutate()}
            variant="destructive"
          >
            Delete view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

function TeamViewIssues({
  team,
  board,
  filters,
  sorted,
}: {
  team: Team;
  board: boolean;
  filters: ReturnType<typeof useIssueFilters>["filters"];
  sorted: boolean;
}) {
  const { workspace } = useWorkspace();
  const states = useTeamStates(team.id);
  const issues = useQuery(
    orpc.issues.list.queryOptions({
      input: {
        workspaceId: workspace.id,
        teamId: team.id,
        ...filters,
        limit: 1000,
      },
    })
  );
  if (!(issues.data && states.data)) {
    return <Loader />;
  }
  return board ? (
    <div className="min-h-0 flex-1">
      <IssueBoard issues={issues.data} sorted={sorted} states={states.data} />
    </div>
  ) : (
    <TeamIssueList issues={issues.data} sorted={sorted} states={states.data} />
  );
}

function WorkspaceViewIssues({
  filters,
}: {
  filters: ReturnType<typeof useIssueFilters>["filters"];
}) {
  const { workspace } = useWorkspace();
  const issues = useQuery(
    orpc.issues.list.queryOptions({
      input: { workspaceId: workspace.id, ...filters, limit: 1000 },
    })
  );
  return issues.data ? <CategoryIssueList issues={issues.data} /> : <Loader />;
}

function ViewContent({ view }: { view: SavedView }) {
  const { teams, me, members } = useWorkspace();
  const params = useSearchParams();
  const { filters, view: layout, set, sorted } = useIssueFilters(me.id);
  const { update } = useViewActions(view);
  const [applied, setApplied] = useState(false);
  const team = teams.find((entry) => entry.id === view.teamId);

  // Opening a view from the sidebar brings no query; apply the saved one.
  useEffect(() => {
    if (applied) {
      return;
    }
    if (!viewQueryFrom(params) && view.query) {
      window.history.replaceState(null, "", `?${view.query}`);
    }
    setApplied(true);
  }, [applied, params, view.query]);

  const current = viewQueryFrom(params);
  const changed = applied && current !== view.query;
  // Mirrors the server: owners edit their views, admins edit shared ones.
  const myRole = members.find((member) => member.id === me.id)?.role ?? "";
  // The server goes by the first role when Better Auth stores several.
  const [firstRole = ""] = myRole.split(",");
  const isAdmin = firstRole === "owner" || firstRole === "admin";
  const canEdit = view.ownerId === me.id || (view.shared && isAdmin);

  return (
    <div
      className={
        layout === "board" ? "flex h-full flex-col" : "flex min-h-full flex-col"
      }
    >
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {view.name}
            <span className="text-muted-foreground text-xs font-normal">
              {team ? team.name : "All teams"}
              {view.shared ? "" : " · private"}
            </span>
          </span>
        }
      >
        <IssueFilterBar teamId={team?.id} />
        {team ? (
          <div className="bg-muted ml-2 hidden gap-0.5 rounded-lg p-0.5 md:flex">
            <Button
              aria-label="List view"
              aria-pressed={layout === "list"}
              className={
                layout === "list"
                  ? "bg-background ring-border/60 hover:bg-background shadow-xs ring-1"
                  : undefined
              }
              onClick={() => set("view", null)}
              size="icon-sm"
              variant="ghost"
            >
              <ListIcon />
            </Button>
            <Button
              aria-label="Board view"
              aria-pressed={layout === "board"}
              className={
                layout === "board"
                  ? "bg-background ring-border/60 hover:bg-background shadow-xs ring-1"
                  : undefined
              }
              onClick={() => set("view", "board")}
              size="icon-sm"
              variant="ghost"
            >
              <KanbanIcon />
            </Button>
          </div>
        ) : null}
        {changed && canEdit ? (
          <Button
            className="ml-2"
            disabled={update.isPending}
            onClick={() => update.mutate({ query: current })}
            size="sm"
          >
            <SaveIcon /> Save changes
          </Button>
        ) : null}
        {canEdit ? <ViewMenu view={view} /> : null}
      </PageHeader>
      {team ? (
        <TeamViewIssues
          board={layout === "board"}
          filters={filters}
          sorted={sorted}
          team={team}
        />
      ) : (
        <WorkspaceViewIssues filters={filters} />
      )}
    </div>
  );
}

function ViewPage() {
  const { viewId } = useParams<{ viewId: string }>();
  const views = useViews();
  if (!views.data) {
    return <Loader />;
  }
  const view = views.data.find((entry) => entry.id === viewId);
  if (!view) {
    return (
      <p className="p-8 text-sm">
        This view doesn't exist, or it's private to someone else.
      </p>
    );
  }
  return <ViewContent key={view.id} view={view} />;
}

export default function SavedViewPage() {
  return (
    <Suspense fallback={<Loader />}>
      <ViewPage />
    </Suspense>
  );
}
