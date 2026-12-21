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
import { BookmarkPlusIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { viewQueryFrom } from "@/lib/views";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

/** Saves the current filters (from the URL) as a named view. */
export function SaveViewButton({ teamId }: { teamId?: string }) {
  const { workspace } = useWorkspace();
  const params = useSearchParams();
  const queryClient = useQueryClient();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(true);
  const save = useMutation({
    mutationFn: () =>
      client.views.create({
        workspaceId: workspace.id,
        name: name.trim(),
        teamId: teamId ?? null,
        query: viewQueryFrom(params),
        shared,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: orpc.views.key() });
      setOpen(false);
      setName("");
      router.push(`/${workspace.slug}/views/${created.id}?${created.query}`);
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger
        render={
          <Button
            aria-label="Save as view"
            size="icon-sm"
            title="Save these filters as a view"
            variant="ghost"
          />
        }
      >
        <BookmarkPlusIcon />
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) {
              save.mutate();
            }
          }}
        >
          <DialogTitle>Save view</DialogTitle>
          <div className="grid gap-1.5">
            <Label htmlFor="view-name">Name</Label>
            <Input
              autoFocus
              id="view-name"
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              placeholder="My urgent bugs"
              value={name}
            />
          </div>
          <Label className="flex items-center gap-2 text-xs font-normal">
            <Checkbox
              checked={shared}
              onCheckedChange={(checked) => setShared(checked)}
            />
            Show it to everyone in the workspace
          </Label>
          <DialogFooter>
            <Button disabled={!name.trim() || save.isPending} type="submit">
              Save view
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
