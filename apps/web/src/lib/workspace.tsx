"use client";

import { useQuery } from "@tanstack/react-query";
import { createContext, use } from "react";

import { authClient } from "@/lib/auth-client";
import { useRealtime } from "@/lib/realtime";
import { SyncPreload } from "@/lib/synced-issues";
import { useLeaveLostTeams } from "@/lib/team-access";
import type { CustomField, Label, Member, Team } from "@/lib/types";
import { orpc } from "@/utils/orpc";

import { useSyncEnabled } from "./zero";

export interface WorkspaceInfo {
  id: string;
  name: string;
  slug: string;
}

interface WorkspaceContextValue {
  /** Custom fields of every team the user sees. */
  fields: CustomField[];
  /** False while the fields first load; a failure doesn't hold pages up. */
  fieldsReady: boolean;
  labels: Label[];
  me: { id: string; name: string };
  members: Member[];
  /** False until the teams have loaded, so pages can tell "loading" from "none". */
  ready: boolean;
  teams: Team[];
  workspace: WorkspaceInfo;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

/** Data every page in a workspace needs: teams, members, labels and fields. */
export function WorkspaceProvider({
  workspace,
  me,
  children,
}: {
  workspace: WorkspaceInfo;
  me: { id: string; name: string };
  children: React.ReactNode;
}) {
  const input = { workspaceId: workspace.id };
  const teams = useQuery(orpc.teams.list.queryOptions({ input }));
  const members = useQuery(orpc.workspaces.members.queryOptions({ input }));
  const labels = useQuery(orpc.labels.list.queryOptions({ input }));
  // Loaded up front so an issue's fields appear along with the issue.
  const fields = useQuery(orpc.fields.list.queryOptions({ input }));
  useRealtime(workspace.id);
  useLeaveLostTeams(workspace, teams.data);
  const synced = useSyncEnabled();

  return (
    <WorkspaceContext
      value={{
        workspace,
        me,
        teams: teams.data ?? [],
        members: members.data ?? [],
        labels: labels.data ?? [],
        fields: fields.data ?? [],
        fieldsReady: fields.isFetched || fields.failureCount > 0,
        ready: teams.isSuccess,
      }}
    >
      {synced ? <SyncPreload workspaceId={workspace.id} /> : null}
      {children}
    </WorkspaceContext>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const value = use(WorkspaceContext);
  if (!value) {
    throw new Error("useWorkspace must be used inside a WorkspaceProvider");
  }
  return value;
}

/** Workflow states of one team, in board order. */
export function useTeamStates(teamId: string | undefined) {
  const { workspace } = useWorkspace();
  return useQuery({
    ...orpc.teams.states.queryOptions({
      input: { workspaceId: workspace.id, teamId: teamId ?? "" },
    }),
    enabled: Boolean(teamId),
    // States rarely change; don't refetch them on every focus.
    staleTime: 60_000,
  });
}

/** The signed-in user's workspaces, for the switcher and redirects. */
export function useMyWorkspaces() {
  return authClient.useListOrganizations();
}
