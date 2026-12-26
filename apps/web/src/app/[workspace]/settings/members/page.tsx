"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@track0/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Input } from "@track0/ui/components/input";
import { Skeleton } from "@track0/ui/components/skeleton";
import {
  ChevronDownIcon,
  LinkIcon,
  LogOutIcon,
  MailIcon,
  MoreHorizontalIcon,
  SearchIcon,
  UserMinusIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { InviteMemberDialog } from "@/components/invite-member-dialog";
import { PageHeader } from "@/components/page-header";
import { PersonSummary } from "@/components/person-summary";
import { authClient } from "@/lib/auth-client";
import type { Role } from "@/lib/member-permissions";
import {
  canManageMembers,
  isOwner,
  isRole,
  memberActions,
  ROLES,
} from "@/lib/member-permissions";
import {
  inviteLink,
  ROLE_INFO,
  toRole,
  unwrap,
  useRefreshMembers,
} from "@/lib/members";
import type { Member } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const DAY_MS = 24 * 60 * 60 * 1000;
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

function expiryLabel(expiresAt: Date | string) {
  const left = new Date(expiresAt).getTime() - Date.now();
  return left <= 0
    ? "Expired"
    : `Expires ${relative.format(Math.ceil(left / DAY_MS), "day")}`;
}

async function copyLink(link: string) {
  try {
    await navigator.clipboard.writeText(link);
    toast.success("Invite link copied");
  } catch {
    toast.error("Couldn't copy the link");
  }
}

function matches(person: Member, search: string) {
  const text = `${person.name} ${person.email}`.toLowerCase();
  return text.includes(search.trim().toLowerCase());
}

/** Owners first, guests last, then by name. */
function byRoleThenName(a: Member, b: Member) {
  return (
    ROLES.indexOf(toRole(b.role)) - ROLES.indexOf(toRole(a.role)) ||
    a.name.localeCompare(b.name)
  );
}

function RoleMenu({ person, roles }: { person: Member; roles: Role[] }) {
  const { workspace } = useWorkspace();
  const refresh = useRefreshMembers(workspace.id);
  const current = toRole(person.role);
  const change = useMutation({
    mutationFn: (role: Role) =>
      unwrap(
        authClient.organization.updateMemberRole({
          memberId: person.memberId,
          role,
          organizationId: workspace.id,
        })
      ),
    onSuccess: (_, role) => {
      toast.success(`${person.name} is now ${ROLE_INFO[role].label}`);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`Role of ${person.name}: ${ROLE_INFO[current].label}`}
            disabled={change.isPending}
            size="sm"
            variant="ghost"
          />
        }
      >
        {ROLE_INFO[current].label}
        <ChevronDownIcon className="text-muted-foreground size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuRadioGroup
          onValueChange={(value) => {
            if (isRole(value) && value !== current) {
              change.mutate(value);
            }
          }}
          value={current}
        >
          {roles.toReversed().map((role) => (
            <DropdownMenuRadioItem closeOnClick key={role} value={role}>
              <span className="grid gap-0.5">
                <span className="font-medium">{ROLE_INFO[role].label}</span>
                <span className="text-muted-foreground text-xs">
                  {ROLE_INFO[role].description}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Asks before removing someone, or before leaving the workspace. */
function RemoveDialog({
  person,
  isMe,
  open,
  onOpenChange,
}: {
  person: Member;
  isMe: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { workspace } = useWorkspace();
  const organizationId = workspace.id;
  const refresh = useRefreshMembers(organizationId);
  // Removing takes an owner or admin, even for yourself; leaving doesn't.
  const remove = useMutation({
    mutationFn: async () => {
      if (isMe) {
        await unwrap(authClient.organization.leave({ organizationId }));
        return;
      }
      await unwrap(
        authClient.organization.removeMember({
          memberIdOrEmail: person.memberId,
          organizationId,
        })
      );
    },
    onSuccess: () => {
      if (isMe) {
        window.location.assign("/");
        return;
      }
      toast.success(`Removed ${person.name}`);
      onOpenChange(false);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-w-sm" showClose={false}>
        <div className="grid gap-2">
          <DialogTitle>
            {isMe ? `Leave ${workspace.name}?` : `Remove ${person.name}?`}
          </DialogTitle>
          <DialogDescription>
            {isMe
              ? "You'll lose access right away, and need a new invitation to come back."
              : `${person.email} will lose access to ${workspace.name} right away. You can invite them again later.`}
          </DialogDescription>
        </div>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            disabled={remove.isPending}
            onClick={() => remove.mutate()}
            variant="destructive"
          >
            {isMe ? "Leave workspace" : "Remove"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PersonRow({
  person,
  myRole,
  ownerCount,
}: {
  person: Member;
  myRole: string;
  ownerCount: number;
}) {
  const { me } = useWorkspace();
  const [confirming, setConfirming] = useState(false);
  const isMe = person.id === me.id;
  const actions = memberActions({
    myRole,
    role: person.role,
    isMe,
    ownerCount,
  });

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <PersonSummary
        detail={person.email}
        image={person.image}
        isMe={isMe}
        name={person.name}
      />
      {actions.roles.length > 0 ? (
        <RoleMenu person={person} roles={actions.roles} />
      ) : (
        <span className="text-muted-foreground px-2.5 text-sm">
          {ROLE_INFO[toRole(person.role)].label}
        </span>
      )}
      {actions.canRemove ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More actions for ${person.name}`}
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem
              onClick={() => setConfirming(true)}
              variant="destructive"
            >
              {isMe ? <LogOutIcon /> : <UserMinusIcon />}
              {isMe ? "Leave workspace" : "Remove"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        // Keeps the roles lined up with rows that have a menu.
        <span aria-hidden className="size-8 shrink-0" />
      )}
      <RemoveDialog
        isMe={isMe}
        onOpenChange={setConfirming}
        open={confirming}
        person={person}
      />
    </li>
  );
}

function PendingInvitations() {
  const { workspace } = useWorkspace();
  const organizationId = workspace.id;
  const refresh = useRefreshMembers(organizationId);
  const invitations = useQuery({
    queryKey: ["invitations", organizationId],
    queryFn: () =>
      unwrap(
        authClient.organization.listInvitations({ query: { organizationId } })
      ),
  });
  const cancel = useMutation({
    mutationFn: (invitationId: string) =>
      unwrap(authClient.organization.cancelInvitation({ invitationId })),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const pending = (invitations.data ?? []).filter(
    (invitation) => invitation.status === "pending"
  );
  if (pending.length === 0) {
    return null;
  }

  return (
    <section className="grid grid-cols-1 gap-3">
      <h2 className="text-sm font-medium">
        Pending invitations{" "}
        <span className="text-muted-foreground font-normal">
          {pending.length}
        </span>
      </h2>
      <ul className="bg-card divide-y rounded-lg border">
        {pending.map((invitation) => (
          <li
            className="flex flex-wrap items-center gap-3 px-4 py-3"
            key={invitation.id}
          >
            <span className="text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed">
              <MailIcon aria-hidden className="size-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">
                {invitation.email}
              </div>
              <div className="text-muted-foreground text-xs">
                {ROLE_INFO[toRole(invitation.role)].label} ·{" "}
                {expiryLabel(invitation.expiresAt)}
              </div>
            </div>
            <div className="flex items-center gap-1">
              <Button
                aria-label={`Copy invite link for ${invitation.email}`}
                onClick={() => copyLink(inviteLink(invitation.id))}
                size="sm"
                variant="ghost"
              >
                <LinkIcon />
                Copy link
              </Button>
              <Button
                aria-label={`Cancel invitation for ${invitation.email}`}
                disabled={cancel.isPending}
                onClick={() => cancel.mutate(invitation.id)}
                size="sm"
                variant="ghost"
              >
                Cancel
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PeopleList({ people, myRole }: { people: Member[]; myRole: string }) {
  const [search, setSearch] = useState("");
  const ownerCount = people.filter((entry) => isOwner(entry.role)).length;
  const shown = people
    .filter((entry) => matches(entry, search))
    .toSorted(byRoleThenName);

  return (
    <section className="grid grid-cols-1 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium">
          People{" "}
          <span className="text-muted-foreground font-normal">
            {people.length}
          </span>
        </h2>
        <div className="relative w-full sm:w-64">
          <SearchIcon
            aria-hidden
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
          />
          <Input
            aria-label="Search people"
            className="h-8 pl-8"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by name or email"
            type="search"
            value={search}
          />
        </div>
      </div>
      <ul className="bg-card divide-y rounded-lg border">
        {shown.map((person) => (
          <PersonRow
            key={person.id}
            myRole={myRole}
            ownerCount={ownerCount}
            person={person}
          />
        ))}
        {shown.length === 0 ? (
          <li className="text-muted-foreground px-4 py-8 text-center text-sm">
            Nobody matches “{search.trim()}”.
          </li>
        ) : null}
      </ul>
    </section>
  );
}

export default function MembersPage() {
  const { workspace, me } = useWorkspace();
  // The same list the sidebar reads, so your role and what you can do
  // here always change together.
  const members = useQuery(
    orpc.workspaces.members.queryOptions({
      input: { workspaceId: workspace.id },
    })
  );
  const myRole = members.data?.find((entry) => entry.id === me.id)?.role ?? "";
  const canManage = canManageMembers(myRole);
  // Agents are members too, but they're managed on the Agents page.
  const people = members.data?.filter((entry) => !entry.isAgent);

  return (
    <div>
      <PageHeader title="Members">
        {canManage ? (
          <InviteMemberDialog myRole={myRole} onCopyLink={copyLink} />
        ) : null}
      </PageHeader>
      <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-8 p-4 md:p-6">
        <p className="text-muted-foreground text-sm">
          Everyone who can sign in to {workspace.name}.
          {myRole && !canManage
            ? " Only owners and admins can invite people or change roles."
            : ""}
        </p>
        {people ? <PeopleList myRole={myRole} people={people} /> : null}
        {people || members.isError ? null : (
          <Skeleton className="h-32 rounded-lg" />
        )}
        {members.isError ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border p-4 text-sm">
            <span>Couldn't load the members. {members.error.message}</span>
            <Button
              onClick={() => members.refetch()}
              size="sm"
              variant="outline"
            >
              Try again
            </Button>
          </div>
        ) : null}
        {canManage ? <PendingInvitations /> : null}
      </div>
    </div>
  );
}
