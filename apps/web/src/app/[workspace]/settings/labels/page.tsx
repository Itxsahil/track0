"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import type { Label } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const SWATCHES = [
  "#eb5757",
  "#f2994a",
  "#f2c94c",
  "#4cb782",
  "#26b5ce",
  "#5e6ad2",
  "#bb87fc",
  "#95a2b3",
];

function ColorInput({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (color: string) => void;
  label: string;
}) {
  return (
    <input
      aria-label={label}
      className="size-6 shrink-0 cursor-pointer border-0 bg-transparent p-0"
      onChange={(event) => onChange(event.target.value)}
      type="color"
      value={value}
    />
  );
}

function LabelRow({ label }: { label: Label }) {
  const { workspace, teams } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState(label.name);
  // Deleting takes two clicks; moving focus away cancels.
  const [confirming, setConfirming] = useState(false);
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: orpc.labels.key() });
    queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
  };
  const update = useMutation({
    mutationFn: (changes: { name?: string; color?: string }) =>
      client.labels.update({
        workspaceId: workspace.id,
        labelId: label.id,
        ...changes,
      }),
    onSuccess: refresh,
    onError: (error) => {
      setName(label.name);
      toast.error(error.message);
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      client.labels.delete({ workspaceId: workspace.id, labelId: label.id }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const team = teams.find((entry) => entry.id === label.teamId);

  return (
    <div className="flex h-10 items-center gap-3 border-b text-sm">
      <ColorInput
        label={`Color of ${label.name}`}
        onChange={(color) => update.mutate({ color })}
        value={label.color}
      />
      <Input
        aria-label="Label name"
        className="h-7 max-w-60 border-transparent"
        onBlur={() => {
          if (name.trim() && name.trim() !== label.name) {
            update.mutate({ name: name.trim() });
          }
        }}
        onChange={(event) => setName(event.target.value)}
        value={name}
      />
      <span className="text-muted-foreground ml-auto text-xs">
        {team ? team.name : "All teams"}
      </span>
      <Button
        aria-label={
          confirming
            ? `Click again to delete ${label.name}`
            : `Delete ${label.name}`
        }
        onBlur={() => setConfirming(false)}
        onClick={() => {
          if (confirming) {
            remove.mutate();
          } else {
            setConfirming(true);
          }
        }}
        size={confirming ? "sm" : "icon-sm"}
        variant={confirming ? "destructive" : "ghost"}
      >
        {confirming ? "Delete?" : <Trash2Icon />}
      </Button>
    </div>
  );
}

export default function LabelsPage() {
  const { workspace, labels } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [color, setColor] = useState(SWATCHES[5] ?? "#5e6ad2");

  const create = useMutation({
    mutationFn: () =>
      client.labels.create({
        workspaceId: workspace.id,
        name: name.trim(),
        color,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.labels.key() });
      setName("");
      setColor(
        SWATCHES[(SWATCHES.indexOf(color) + 1) % SWATCHES.length] ?? color
      );
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <div>
      <PageHeader title="Labels" />
      <div className="grid max-w-2xl gap-6 p-6">
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) {
              create.mutate();
            }
          }}
        >
          <ColorInput
            label="New label color"
            onChange={setColor}
            value={color}
          />
          <Input
            aria-label="New label name"
            onChange={(event) => setName(event.target.value)}
            placeholder="Bug, Feature, Docs…"
            value={name}
          />
          <Button disabled={!name.trim() || create.isPending} type="submit">
            Add label
          </Button>
        </form>
        <section>
          {labels.length === 0 && (
            <p className="text-muted-foreground text-sm">No labels yet.</p>
          )}
          {labels.map((label) => (
            <LabelRow key={label.id} label={label} />
          ))}
        </section>
      </div>
    </div>
  );
}
