"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Input } from "@track0/ui/components/input";
import { MoreHorizontalIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { authClient } from "@/lib/auth-client";
import { Avatar } from "@/lib/issue-meta";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const ROLES = ["guest", "member", "admin", "owner"] as const;
type Role = (typeof ROLES)[number];

function isRole(value: unknown): value is Role {
  return ROLES.some((role) => role === value);
}

/** Better Auth reports errors in the result; turn them into thrown ones. */
async function unwrap<T>(
  promise: Promise<{ data: T | null; error: { message?: string } | null }>
): Promise<T | null> {
  const result = await promise;
  if (result.error) {
    throw new Error(result.error.message ?? "Something went wrong");
  }
  return result.data;
}

export default function MembersPage() {
  const { workspace, me, members: workspaceMembers } = useWorkspace();
  const queryClient = useQueryClient();
  // Agents are members too, but they're managed on the Agents page.
  const agentIds = new Set(
    workspaceMembers.filter((entry) => entry.isAgent).map((entry) => entry.id)
  );
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const organizationId = workspace.id;

  const members = useQuery({
    queryKey: ["members", organizationId],
    queryFn: () =>
      unwrap(
        authClient.organization.listMembers({ query: { organizationId } })
      ),
  });
  const invitations = useQuery({
    queryKey: ["invitations", organizationId],
    queryFn: () =>
      unwrap(
        authClient.organization.listInvitations({ query: { organizationId } })
      ),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["members", organizationId] });
    queryClient.invalidateQueries({
      queryKey: ["invitations", organizationId],
    });
    queryClient.invalidateQueries({ queryKey: orpc.workspaces.key() });
  };
  const onError = (error: Error) => toast.error(error.message);

  const invite = useMutation({
    mutationFn: () =>
      unwrap(
        authClient.organization.inviteMember({
          email: email.trim(),
          role,
          organizationId,
        })
      ),
    onSuccess: () => {
      toast.success(`Invited ${email.trim()}`, {
        description:
          "Until email is set up, the invite link is in the server log.",
      });
      setEmail("");
      refresh();
    },
    onError,
  });
  const cancelInvite = useMutation({
    mutationFn: (invitationId: string) =>
      unwrap(authClient.organization.cancelInvitation({ invitationId })),
    onSuccess: refresh,
    onError,
  });
  const changeRole = useMutation({
    mutationFn: (input: { memberId: string; role: Role }) =>
      unwrap(
        authClient.organization.updateMemberRole({ ...input, organizationId })
      ),
    onSuccess: refresh,
    onError,
  });
  const remove = useMutation({
    mutationFn: (memberId: string) =>
      unwrap(
        authClient.organization.removeMember({
          memberIdOrEmail: memberId,
          organizationId,
        })
      ),
    onSuccess: refresh,
    onError,
  });

  const pending = (invitations.data ?? []).filter(
    (invitation) => invitation.status === "pending"
  );

  const people = (members.data?.members ?? []).filter(
    (entry) => !agentIds.has(entry.userId)
  );

  return (
    <div>
      <PageHeader title="Members" />
      <div className="grid max-w-2xl gap-8 p-6">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim()) {
              invite.mutate();
            }
          }}
        >
          <Input
            aria-label="Email to invite"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="teammate@example.com"
            type="email"
            value={email}
          />
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button variant="outline" />}>
              {role}
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuRadioGroup
                onValueChange={(value) => {
                  if (isRole(value)) {
                    setRole(value);
                  }
                }}
                value={role}
              >
                {ROLES.map((entry) => (
                  <DropdownMenuRadioItem key={entry} value={entry}>
                    {entry}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button disabled={!email.trim() || invite.isPending} type="submit">
            Invite
          </Button>
        </form>
        <p className="text-muted-foreground -mt-2 text-xs">
          Guests are for people outside your company: they see only the teams
          you add them to, on each team's Members tab, and can't change
          workspace settings.
        </p>

        <section className="grid gap-1">
          <h2 className="text-muted-foreground text-xs font-medium">
            {people.length} members
          </h2>
          {people.map((entry) => (
            <div
              className="flex h-10 items-center gap-3 border-b text-sm"
              key={entry.id}
            >
              <Avatar image={entry.user.image} name={entry.user.name} />
              <div className="min-w-0 flex-1">
                <div className="truncate">
                  {entry.user.name}
                  {entry.userId === me.id && (
                    <span className="text-muted-foreground"> (you)</span>
                  )}
                </div>
                <div className="text-muted-foreground truncate text-xs">
                  {entry.user.email}
                </div>
              </div>
              <span className="text-muted-foreground text-xs">
                {entry.role}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      aria-label={`Manage ${entry.user.name}`}
                      size="icon-sm"
                      variant="ghost"
                    />
                  }
                >
                  <MoreHorizontalIcon />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {ROLES.map((entryRole) => (
                    <DropdownMenuItem
                      disabled={entry.role === entryRole}
                      key={entryRole}
                      onClick={() =>
                        changeRole.mutate({
                          memberId: entry.id,
                          role: entryRole,
                        })
                      }
                    >
                      Make {entryRole}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => remove.mutate(entry.id)}
                    variant="destructive"
                  >
                    {entry.userId === me.id ? "Leave workspace" : "Remove"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ))}
        </section>

        {pending.length > 0 && (
          <section className="grid gap-1">
            <h2 className="text-muted-foreground text-xs font-medium">
              Pending invitations
            </h2>
            {pending.map((invitation) => (
              <div
                className="flex h-10 items-center gap-3 border-b text-sm"
                key={invitation.id}
              >
                <span className="flex-1 truncate">{invitation.email}</span>
                <span className="text-muted-foreground text-xs">
                  {invitation.role}
                </span>
                <Button
                  onClick={() => cancelInvite.mutate(invitation.id)}
                  size="sm"
                  variant="ghost"
                >
                  Cancel
                </Button>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
