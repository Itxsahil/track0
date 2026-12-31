"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from "@track0/ui/components/dialog";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { browserTimeZone } from "@/lib/cycle-plan";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const TEAM_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,6}$/u;

export function CreateTeamDialog() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [isPrivate, setIsPrivate] = useState(false);

  const create = useMutation({
    mutationFn: () =>
      client.teams.create({
        workspaceId: workspace.id,
        name: name.trim(),
        key,
        private: isPrivate,
        // Cycles follow the creator's clock until someone changes it.
        timeZone: browserTimeZone(),
      }),
    onSuccess: (team) => {
      queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
      setOpen(false);
      setName("");
      setKey("");
      setIsPrivate(false);
      router.push(`/${workspace.slug}/team/${team.key}`);
    },
    onError: (error) => toast.error(error.message),
  });

  const valid = name.trim().length > 0 && TEAM_KEY_PATTERN.test(key);

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button
            aria-label="New team"
            size="icon-xs"
            title="New team"
            variant="ghost"
          />
        }
      >
        <PlusIcon />
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) {
              create.mutate();
            }
          }}
        >
          <DialogTitle>New team</DialogTitle>
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <div className="grid gap-1.5">
              <Label htmlFor="new-team-name">Name</Label>
              <Input
                autoFocus
                id="new-team-name"
                onChange={(event) => setName(event.target.value)}
                placeholder="Design"
                value={name}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="new-team-key">Key</Label>
              <Input
                id="new-team-key"
                onChange={(event) =>
                  setKey(event.target.value.toUpperCase().slice(0, 7))
                }
                placeholder="DES"
                value={key}
              />
            </div>
          </div>
          <Label className="flex items-start gap-2 text-xs font-normal">
            <Checkbox
              checked={isPrivate}
              onCheckedChange={(checked) => setIsPrivate(checked)}
            />
            <span>
              Private team: only its members, and workspace owners and admins,
              can see it and its issues.
            </span>
          </Label>
          <DialogFooter>
            <Button disabled={!valid || create.isPending} type="submit">
              Create team
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
