"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@track0/ui/components/popover";
import type { LucideIcon } from "lucide-react";
import { BotIcon, GlobeIcon, LockIcon, UserPlusIcon } from "lucide-react";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { PersonSummary } from "@/components/person-summary";
import { TeamTabs } from "@/components/team-tabs";
import {
  canManageMembers,
  needsTeamMembership,
} from "@/lib/member-permissions";
import { ROLE_INFO, toRole } from "@/lib/members";
import type { Member, Outputs, Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type TeamMember = Outputs["teams"]["members"][number];

const names = new Intl.ListFormat(undefined, { type: "conjunction" });
/** How many people the "will lose access" message names. */
const MAX_NAMED = 3;

function useCanManage() {
  const { me, members } = useWorkspace();
  return canManageMembers(
    members.find((entry) => entry.id === me.id)?.role ?? ""
  );
}

/** Resolves once the teams have reloaded, so a change stays "pending" until it shows. */
function useRefreshTeams() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
}

/** Under a name: the email, or that it's an agent (their emails aren't real). */
function detailOf(person: { email?: string; isAgent: boolean }) {
  return person.isAgent ? "AI agent" : person.email;
}

function nameList(people: Member[]) {
  const named = people.slice(0, MAX_NAMED).map((entry) => entry.name);
  const more = people.length - named.length;
  return names.format(more > 0 ? [...named, `${more} more`] : named);
}

function VisibilityOption({
  icon: Icon,
  label,
  description,
  checked,
  disabled,
  onSelect,
}: {
  icon: LucideIcon;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  return (
    <label className="has-enabled:hover:bg-muted/50 has-checked:border-brand has-checked:bg-accent has-focus-visible:ring-ring/50 bg-card flex items-start gap-3 rounded-lg border px-4 py-3 has-focus-visible:ring-3 has-enabled:cursor-pointer">
      <input
        checked={checked}
        className="accent-primary mt-0.5 outline-none"
        disabled={disabled}
        name="team-visibility"
        onChange={onSelect}
        type="radio"
      />
      <span className="grid gap-0.5">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Icon aria-hidden className="size-3.5" />
          {label}
        </span>
        <span className="text-muted-foreground text-xs">{description}</span>
      </span>
    </label>
  );
}

/** Public or private. Asks first when going private hides the team from people. */
function TeamVisibility({
  team,
  onTeam,
}: {
  team: Team;
  onTeam: TeamMember[];
}) {
  const { workspace, members } = useWorkspace();
  const canManage = useCanManage();
  const refresh = useRefreshTeams();
  const [confirming, setConfirming] = useState(false);
  const setPrivate = useMutation({
    mutationFn: (value: boolean) =>
      client.teams.setPrivate({
        workspaceId: workspace.id,
        teamId: team.id,
        private: value,
      }),
    onSuccess: async (_, value) => {
      toast.success(`${team.name} is now ${value ? "private" : "public"}`);
      await refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  // Show the choice at once; it falls back if the server refuses.
  const isPrivate = setPrivate.isPending ? setPrivate.variables : team.private;
  const onTeamIds = new Set(onTeam.map((entry) => entry.id));
  // Guests who aren't on the team can't see it now either.
  const losing = members.filter(
    (entry) =>
      !(onTeamIds.has(entry.id) || needsTeamMembership(entry.role, false)) &&
      needsTeamMembership(entry.role, true)
  );
  const disabled = !canManage || setPrivate.isPending;

  return (
    <section className="grid grid-cols-1 gap-3">
      <h2 className="text-sm font-medium" id="team-visibility">
        Who can see {team.name}
      </h2>
      <div
        aria-labelledby="team-visibility"
        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        role="radiogroup"
      >
        <VisibilityOption
          checked={!isPrivate}
          description={`Every member of ${workspace.name}, plus guests added below`}
          disabled={disabled}
          icon={GlobeIcon}
          label="Public"
          onSelect={() => setPrivate.mutate(false)}
        />
        <VisibilityOption
          checked={isPrivate}
          description="Only people added below, plus workspace owners and admins"
          disabled={disabled}
          icon={LockIcon}
          label="Private"
          onSelect={() => {
            if (losing.length > 0) {
              setConfirming(true);
              return;
            }
            setPrivate.mutate(true);
          }}
        />
      </div>
      {canManage ? null : (
        <p className="text-muted-foreground text-xs">
          Only workspace owners and admins can change this, or who's on the
          team.
        </p>
      )}
      <ConfirmDialog
        action="Make private"
        description={`${nameList(losing)} will no longer see this team or its issues. To keep someone's access, add them to the team first.`}
        onConfirm={() => setPrivate.mutate(true)}
        onOpenChange={setConfirming}
        open={confirming}
        title={`Make ${team.name} private?`}
      />
    </section>
  );
}

function AddRow({ person, team }: { person: Member; team: Team }) {
  const { workspace } = useWorkspace();
  const refresh = useRefreshTeams();
  const add = useMutation({
    mutationFn: () =>
      client.teams.addMember({
        workspaceId: workspace.id,
        teamId: team.id,
        userId: person.id,
      }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  return (
    <li>
      <button
        className="hover:bg-muted focus-visible:bg-muted flex w-full items-center gap-3 rounded-md px-2 py-1.5 outline-none disabled:opacity-50"
        disabled={add.isPending}
        onClick={() => add.mutate()}
        type="button"
      >
        <PersonSummary
          detail={detailOf(person)}
          image={person.image}
          name={person.name}
        />
        <span className="text-muted-foreground text-xs">
          {add.isPending ? "Adding…" : "Add"}
        </span>
      </button>
    </li>
  );
}

/** Search the workspace and add people; it stays open to add several. */
function AddPeople({ team }: { team: Team }) {
  const { workspace, members } = useWorkspace();
  const [search, setSearch] = useState("");
  const onTeam = useQuery(
    orpc.teams.members.queryOptions({
      input: { workspaceId: workspace.id, teamId: team.id },
    })
  );
  if (!onTeam.data) {
    return null;
  }
  const onTeamIds = new Set(onTeam.data.map((entry) => entry.id));
  const addable = members.filter((entry) => !onTeamIds.has(entry.id));
  const query = search.trim().toLowerCase();
  const shown = addable.filter((entry) =>
    `${entry.name} ${detailOf(entry)}`.toLowerCase().includes(query)
  );

  return (
    <Popover onOpenChange={() => setSearch("")}>
      <PopoverTrigger render={<Button size="sm" />}>
        <UserPlusIcon />
        Add people
      </PopoverTrigger>
      <PopoverContent align="end" className="grid w-80 grid-cols-1 gap-2">
        {addable.length > 0 ? (
          <Input
            aria-label={`Search people to add to ${team.name}`}
            className="h-8"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name or email"
            value={search}
          />
        ) : null}
        {shown.length > 0 ? (
          <ul className="max-h-72 overflow-y-auto">
            {shown.map((person) => (
              <AddRow key={person.id} person={person} team={team} />
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground px-2 py-4 text-center text-sm">
            {addable.length > 0
              ? `Nobody matches “${search.trim()}”.`
              : `Everyone in ${workspace.name} is on this team.`}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

function MemberRow({
  person,
  email,
  team,
}: {
  person: TeamMember;
  email: string | undefined;
  team: Team;
}) {
  const { workspace, me } = useWorkspace();
  const canManage = useCanManage();
  const refresh = useRefreshTeams();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      client.teams.removeMember({
        workspaceId: workspace.id,
        teamId: team.id,
        userId: person.id,
      }),
    onSuccess: async () => {
      toast.success(`Removed ${person.name} from ${team.name}`);
      await refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <PersonSummary
        detail={detailOf({ email, isAgent: person.isAgent })}
        image={person.image}
        isMe={person.id === me.id}
        name={person.name}
      />
      <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
        {person.isAgent ? <BotIcon aria-hidden className="size-3.5" /> : null}
        {person.isAgent ? "Agent" : ROLE_INFO[toRole(person.role)].label}
      </span>
      {canManage ? (
        <Button
          aria-label={`Remove ${person.name} from ${team.name}`}
          disabled={remove.isPending}
          onClick={() => {
            if (needsTeamMembership(person.role, team.private)) {
              setConfirming(true);
              return;
            }
            remove.mutate();
          }}
          size="sm"
          variant="ghost"
        >
          Remove
        </Button>
      ) : null}
      <ConfirmDialog
        action="Remove"
        description={`They'll no longer see ${team.name} or its issues. You can add them again later.`}
        onConfirm={() => remove.mutate()}
        onOpenChange={setConfirming}
        open={confirming}
        title={`Remove ${person.name} from ${team.name}?`}
      />
    </li>
  );
}

function TeamMembers({ team }: { team: Team }) {
  const { workspace, members } = useWorkspace();
  const teamMembers = useQuery(
    orpc.teams.members.queryOptions({
      input: { workspaceId: workspace.id, teamId: team.id },
    })
  );
  if (!teamMembers.data) {
    return <Loader />;
  }
  const emails = new Map(members.map((entry) => [entry.id, entry.email]));

  return (
    <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-8 p-4 md:p-6">
      <TeamVisibility onTeam={teamMembers.data} team={team} />
      <section className="grid grid-cols-1 gap-3">
        <h2 className="text-sm font-medium">
          On this team{" "}
          <span className="text-muted-foreground font-normal">
            {teamMembers.data.length}
          </span>
        </h2>
        <ul className="bg-card divide-y rounded-lg border">
          {teamMembers.data.map((person) => (
            <MemberRow
              email={emails.get(person.id)}
              key={person.id}
              person={person}
              team={team}
            />
          ))}
          {teamMembers.data.length === 0 ? (
            <li className="text-muted-foreground px-4 py-8 text-center text-sm">
              Nobody has been added to {team.name} yet.
            </li>
          ) : null}
        </ul>
      </section>
    </div>
  );
}

export default function TeamMembersPage() {
  const { teamKey } = useParams<{ teamKey: string }>();
  const { teams, ready } = useWorkspace();
  const canManage = useCanManage();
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
      <PageHeader title={<TeamTabs active="members" team={team} />}>
        {canManage ? <AddPeople team={team} /> : null}
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TeamMembers team={team} />
      </div>
    </div>
  );
}
