"use client";

import { useMutation } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@track0/ui/components/dialog";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { UserPlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import type { Role } from "@/lib/member-permissions";
import { assignableRoles } from "@/lib/member-permissions";
import {
  inviteLink,
  ROLE_INFO,
  unwrap,
  useRefreshMembers,
} from "@/lib/members";
import { useWorkspace } from "@/lib/workspace";

export function InviteMemberDialog({
  myRole,
  onCopyLink,
}: {
  myRole: string;
  onCopyLink: (link: string) => void;
}) {
  const { workspace } = useWorkspace();
  const refresh = useRefreshMembers(workspace.id);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");

  const invite = useMutation({
    mutationFn: (input: { email: string; role: Role }) =>
      unwrap(
        authClient.organization.inviteMember({
          ...input,
          organizationId: workspace.id,
        })
      ),
    onSuccess: (invitation, input) => {
      toast.success(`Invited ${input.email}`, {
        action: invitation
          ? {
              label: "Copy link",
              onClick: () => onCopyLink(inviteLink(invitation.id)),
            }
          : undefined,
      });
      setOpen(false);
      setEmail("");
      setRole("member");
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={<Button size="sm" />}>
        <UserPlusIcon />
        Invite people
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (email.trim()) {
              invite.mutate({ email: email.trim(), role });
            }
          }}
        >
          <div className="grid gap-2">
            <DialogTitle>Invite to {workspace.name}</DialogTitle>
            <DialogDescription>
              They join with this email address. The invitation lasts 7 days.
            </DialogDescription>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="invite-email">Email</Label>
            <Input
              autoFocus
              id="invite-email"
              onChange={(event) => setEmail(event.target.value)}
              placeholder="teammate@example.com"
              required
              type="email"
              value={email}
            />
          </div>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Role</legend>
            {assignableRoles(myRole).map((entry) => (
              <label
                className="hover:bg-muted/50 has-checked:border-brand has-checked:bg-accent has-focus-visible:ring-ring/50 flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 has-focus-visible:ring-3"
                key={entry}
              >
                <input
                  checked={role === entry}
                  className="accent-primary mt-0.5 outline-none"
                  name="invite-role"
                  onChange={() => setRole(entry)}
                  type="radio"
                  value={entry}
                />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">
                    {ROLE_INFO[entry].label}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {ROLE_INFO[entry].description}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <DialogFooter>
            <Button disabled={!email.trim() || invite.isPending} type="submit">
              {invite.isPending ? "Inviting…" : "Send invitation"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
