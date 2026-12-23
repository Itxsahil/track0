"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import { Label } from "@track0/ui/components/label";
import { BotIcon, LockIcon } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { TeamTabs } from "@/components/team-tabs";
import { Avatar } from "@/lib/issue-meta";
import type { Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

function roleLabel(role: string, isAgent: boolean) {
  if (isAgent) {
    return "Agent";
  }
  const [first = "member"] = role.split(",");
  return first.charAt(0).toUpperCase() + first.slice(1);
}

function useCanManage() {
  const { me, members } = useWorkspace();
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  return role.startsWith("owner") || role.startsWith("admin");
}

function TeamMembers({ team }: { team: Team }) {
  const { workspace, members } = useWorkspace();
  const queryClient = useQueryClient();
  const canManage = useCanManage();
  const [adding, setAdding] = useState("");
  const input = { workspaceId: workspace.id, teamId: team.id };
  const teamMembers = useQuery(orpc.teams.members.queryOptions({ input }));
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.teams.key() });

  const add = useMutation({
    mutationFn: (userId: string) =>
      client.teams.addMember({ ...input, userId }),
    onSuccess: () => {
      setAdding("");
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: (userId: string) =>
      client.teams.removeMember({ ...input, userId }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const setPrivate = useMutation({
    mutationFn: (value: boolean) =>
      client.teams.setPrivate({ ...input, private: value }),
    onSuccess: (_, value) => {
      toast.success(
        value ? `${team.name} is now private` : `${team.name} is now public`
      );
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  if (!teamMembers.data) {
    return <Loader />;
  }
  const inTeam = new Set(teamMembers.data.map((entry) => entry.id));
  const addable = members.filter((entry) => !inTeam.has(entry.id));

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-6 p-6">
      <section className="grid gap-2">
        <Label className="flex items-start gap-2 text-sm font-normal">
          <Checkbox
            checked={team.private}
            disabled={!canManage || setPrivate.isPending}
            onCheckedChange={(checked) => setPrivate.mutate(checked)}
          />
          <span className="grid gap-0.5">
            <span className="flex items-center gap-1.5 font-medium">
              <LockIcon className="size-3.5" />
              Private team
            </span>
            <span className="text-muted-foreground text-xs">
              Only the people below, and workspace owners and admins, can see{" "}
              {team.name} and its issues. Public teams are open to every member
              of {workspace.name}.
            </span>
          </span>
        </Label>
        <p className="text-muted-foreground text-xs">
          Guests see a team only if they're added here, private or not.
          {canManage
            ? ""
            : " Only workspace owners and admins can change who's on a team."}
        </p>
      </section>

      {canManage ? (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (adding) {
              add.mutate(adding);
            }
          }}
        >
          <select
            aria-label="Person to add"
            className="border-input bg-background h-8 min-w-56 rounded-md border px-2 text-xs"
            onChange={(event) => setAdding(event.target.value)}
            value={adding}
          >
            <option value="">Add someone to {team.name}…</option>
            {addable.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name} ({roleLabel(entry.role, entry.isAgent)})
              </option>
            ))}
          </select>
          <Button disabled={!adding || add.isPending} size="sm" type="submit">
            Add
          </Button>
        </form>
      ) : null}

      <ul className="grid border-t">
        {teamMembers.data.length === 0 ? (
          <li className="text-muted-foreground py-4 text-xs">
            Nobody has been added to {team.name} yet.
          </li>
        ) : null}
        {teamMembers.data.map((entry) => (
          <li className="flex items-center gap-3 border-b py-2" key={entry.id}>
            <Avatar image={entry.image} name={entry.name} />
            <span className="flex-1 text-sm">{entry.name}</span>
            <span className="text-muted-foreground flex items-center gap-1 text-xs">
              {entry.isAgent ? <BotIcon className="size-3" /> : null}
              {roleLabel(entry.role, entry.isAgent)}
            </span>
            {canManage ? (
              <Button
                disabled={remove.isPending}
                onClick={() => remove.mutate(entry.id)}
                size="xs"
                variant="ghost"
              >
                Remove
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function TeamMembersPage() {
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
      <PageHeader title={<TeamTabs active="members" team={team} />} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TeamMembers team={team} />
      </div>
    </div>
  );
}
