"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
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

import { DatePicker } from "@/components/date-picker";
import { AssigneePicker } from "@/components/issue-pickers";
import { ProjectStatusPicker, TeamsPicker } from "@/components/project-pickers";
import type { ProjectStatus } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

function CreateProjectForm({
  defaultTeamId,
  onDone,
}: {
  defaultTeamId?: string;
  onDone: () => void;
}) {
  const { workspace, teams, me } = useWorkspace();
  const queryClient = useQueryClient();
  const router = useRouter();
  const firstTeam = defaultTeamId ?? teams[0]?.id;
  const [name, setName] = useState("");
  const [teamIds, setTeamIds] = useState<string[]>(
    firstTeam ? [firstTeam] : []
  );
  const [status, setStatus] = useState<ProjectStatus>("planned");
  const [leadId, setLeadId] = useState<string | null>(me.id);
  const [targetDate, setTargetDate] = useState("");

  const create = useMutation({
    mutationFn: () =>
      client.projects.create({
        workspaceId: workspace.id,
        name: name.trim(),
        teamIds,
        status,
        leadId,
        targetDate: targetDate || null,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: orpc.projects.key() });
      onDone();
      router.push(`/${workspace.slug}/projects/${created.id}`);
    },
    onError: (error) => toast.error(error.message),
  });

  if (teams.length === 0) {
    return <p className="text-sm">Create a team first, from the sidebar.</p>;
  }
  const valid = name.trim().length > 0 && teamIds.length > 0;

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) {
          create.mutate();
        }
      }}
    >
      <DialogTitle>New project</DialogTitle>
      <div className="grid gap-1.5">
        <Label htmlFor="project-name">Name</Label>
        <Input
          autoFocus
          id="project-name"
          maxLength={200}
          onChange={(event) => setName(event.target.value)}
          placeholder="Mobile launch"
          value={name}
        />
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <ProjectStatusPicker onChange={setStatus} status={status} />
        <TeamsPicker onChange={setTeamIds} teamIds={teamIds} />
        <AssigneePicker
          assigneeId={leadId}
          emptyLabel="No lead"
          look="full"
          onChange={setLeadId}
          role="Lead"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="project-target">Target date (optional)</Label>
        <DatePicker
          id="project-target"
          onChange={(next) => setTargetDate(next ?? "")}
          placeholder="No target date"
          value={targetDate}
          variant="outline"
        />
      </div>
      <DialogFooter>
        <Button disabled={!valid || create.isPending} type="submit">
          Create project
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CreateProjectDialog({
  defaultTeamId,
}: {
  defaultTeamId?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={<Button size="sm" />}>
        <PlusIcon /> New project
      </DialogTrigger>
      <DialogContent className="max-w-md">
        {open ? (
          <CreateProjectForm
            defaultTeamId={defaultTeamId}
            onDone={() => setOpen(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
