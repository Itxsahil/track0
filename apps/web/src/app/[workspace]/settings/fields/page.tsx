"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { PlusIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import type { FormEvent } from "react";
import { useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const TYPES = [
  { value: "select", label: "Select" },
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "checkbox", label: "Checkbox" },
  { value: "url", label: "Link" },
] as const;
type FieldType = (typeof TYPES)[number]["value"];

const OPTION_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#22c55e",
  "#0ea5e9",
  "#8b5cf6",
  "#95a2b3",
];

interface OptionDraft {
  color: string;
  id?: string;
  name: string;
}

function useIsAdmin() {
  const { me, members } = useWorkspace();
  const role = members.find((entry) => entry.id === me.id)?.role ?? "";
  return role.startsWith("owner") || role.startsWith("admin");
}

/** Rows of option name and color, with add and remove. */
function OptionsEditor({
  options,
  onChange,
}: {
  onChange: (next: OptionDraft[]) => void;
  options: OptionDraft[];
}) {
  return (
    <div className="grid gap-1.5">
      {options.map((option, index) => (
        <div className="flex items-center gap-2" key={option.id ?? index}>
          <input
            aria-label={`Color of option ${index + 1}`}
            className="h-6 w-8 cursor-pointer border-0 bg-transparent p-0"
            onChange={(event) =>
              onChange(
                options.map((entry, at) =>
                  at === index ? { ...entry, color: event.target.value } : entry
                )
              )
            }
            type="color"
            value={option.color}
          />
          <Input
            aria-label={`Option ${index + 1}`}
            className="h-8 max-w-56"
            maxLength={40}
            onChange={(event) =>
              onChange(
                options.map((entry, at) =>
                  at === index ? { ...entry, name: event.target.value } : entry
                )
              )
            }
            placeholder="Option name"
            value={option.name}
          />
          <Button
            aria-label={`Remove option ${option.name || index + 1}`}
            disabled={options.length === 1}
            onClick={() => onChange(options.filter((_, at) => at !== index))}
            size="icon-xs"
            variant="ghost"
          >
            <XIcon />
          </Button>
        </div>
      ))}
      <Button
        className="justify-self-start"
        onClick={() =>
          onChange([
            ...options,
            {
              name: "",
              color:
                OPTION_COLORS[options.length % OPTION_COLORS.length] ??
                "#95a2b3",
            },
          ])
        }
        size="xs"
        type="button"
        variant="ghost"
      >
        <PlusIcon />
        Add option
      </Button>
    </div>
  );
}

function CreateFieldForm() {
  const { workspace, teams } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("select");
  const [teamId, setTeamId] = useState("");
  const [options, setOptions] = useState<OptionDraft[]>([
    { name: "", color: OPTION_COLORS[0] ?? "#ef4444" },
  ]);
  const create = useMutation({
    mutationFn: () =>
      client.fields.create({
        workspaceId: workspace.id,
        name: name.trim(),
        type,
        teamId: teamId || null,
        options:
          type === "select"
            ? options.filter((option) => option.name.trim())
            : undefined,
      }),
    onSuccess: () => {
      toast.success(`Added ${name.trim()}`);
      setName("");
      setOptions([{ name: "", color: OPTION_COLORS[0] ?? "#ef4444" }]);
      queryClient.invalidateQueries({ queryKey: orpc.fields.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  const ready =
    name.trim() &&
    (type !== "select" || options.some((option) => option.name.trim()));
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) {
      create.mutate();
    }
  };

  return (
    <form className="grid gap-2" onSubmit={onSubmit}>
      <Label htmlFor="field-name">New field</Label>
      <div className="flex flex-wrap gap-2">
        <Input
          className="max-w-56"
          id="field-name"
          maxLength={40}
          onChange={(event) => setName(event.target.value)}
          placeholder="Name, such as Severity"
          value={name}
        />
        <select
          aria-label="Type"
          className="border-input bg-background h-8 rounded-md border px-2 text-xs"
          onChange={(event) => {
            const next = TYPES.find(
              (entry) => entry.value === event.target.value
            );
            if (next) {
              setType(next.value);
            }
          }}
          value={type}
        >
          {TYPES.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Teams"
          className="border-input bg-background h-8 rounded-md border px-2 text-xs"
          onChange={(event) => setTeamId(event.target.value)}
          value={teamId}
        >
          <option value="">All teams</option>
          {teams.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name} only
            </option>
          ))}
        </select>
      </div>
      {type === "select" ? (
        <OptionsEditor onChange={setOptions} options={options} />
      ) : null}
      <Button
        className="justify-self-start"
        disabled={!ready || create.isPending}
        type="submit"
      >
        Add field
      </Button>
    </form>
  );
}

interface FieldRow {
  id: string;
  name: string;
  options: OptionDraft[];
  teamId: string | null;
  type: FieldType;
}

function FieldItem({
  field,
  canManage,
}: {
  canManage: boolean;
  field: FieldRow;
}) {
  const { workspace, teams } = useWorkspace();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [options, setOptions] = useState<OptionDraft[]>(field.options);
  const [confirming, setConfirming] = useState(false);
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.fields.key() });
  const save = useMutation({
    mutationFn: () =>
      client.fields.update({
        workspaceId: workspace.id,
        fieldId: field.id,
        options: options.filter((option) => option.name.trim()),
      }),
    onSuccess: () => {
      setEditing(false);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const remove = useMutation({
    mutationFn: () =>
      client.fields.delete({ workspaceId: workspace.id, fieldId: field.id }),
    onSuccess: () => {
      toast.success(`Deleted ${field.name}`);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });
  const scope = field.teamId
    ? `${teams.find((entry) => entry.id === field.teamId)?.name ?? "A team"} only`
    : "All teams";
  const typeLabel = TYPES.find((entry) => entry.value === field.type)?.label;

  return (
    <li className="grid gap-2 border-b py-3">
      <div className="flex items-center gap-3">
        <SlidersHorizontalIcon className="text-muted-foreground size-4" />
        <div className="grid min-w-0 flex-1 gap-1">
          <span className="text-sm font-medium">{field.name}</span>
          <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
            {typeLabel} · {scope}
            {field.type === "select"
              ? field.options.map((option) => (
                  <span
                    className="border-input flex items-center gap-1 rounded-md border px-1.5"
                    key={option.id ?? option.name}
                  >
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: option.color }}
                    />
                    {option.name}
                  </span>
                ))
              : null}
          </span>
        </div>
        {canManage ? (
          <>
            {field.type === "select" ? (
              <Button
                onClick={() => setEditing(!editing)}
                size="xs"
                variant="outline"
              >
                {editing ? "Close" : "Edit options"}
              </Button>
            ) : null}
            <Button
              aria-label={
                confirming
                  ? `Click again to delete ${field.name} and its values`
                  : `Delete ${field.name}`
              }
              disabled={remove.isPending}
              onBlur={() => setConfirming(false)}
              onClick={() => {
                if (confirming) {
                  remove.mutate();
                  return;
                }
                setConfirming(true);
              }}
              size="xs"
              variant={confirming ? "destructive" : "ghost"}
            >
              {confirming ? "Delete with values?" : "Delete"}
            </Button>
          </>
        ) : null}
      </div>
      {editing ? (
        <div className="grid gap-2 pl-7">
          <OptionsEditor onChange={setOptions} options={options} />
          <p className="text-muted-foreground text-xs">
            Renaming an option keeps it on issues. Removing one clears it from
            the issues that had it.
          </p>
          <Button
            className="justify-self-start"
            disabled={save.isPending}
            onClick={() => save.mutate()}
            size="xs"
          >
            Save options
          </Button>
        </div>
      ) : null}
    </li>
  );
}

export default function CustomFieldsPage() {
  const { workspace } = useWorkspace();
  const canManage = useIsAdmin();
  const fields = useQuery(
    orpc.fields.list.queryOptions({ input: { workspaceId: workspace.id } })
  );
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Custom fields" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid w-full max-w-3xl gap-6 p-6">
          <p className="text-muted-foreground text-xs">
            Add your own fields to issues, such as Severity, Customer or Story
            points. A field can apply to every team or to one. Each issue shows
            its fields in the sidebar, and changes appear in its history and in
            webhooks.
          </p>
          {canManage ? (
            <CreateFieldForm />
          ) : (
            <p className="text-xs">
              Only workspace owners and admins can add fields.
            </p>
          )}
          {fields.data ? (
            <ul className="grid border-t">
              {fields.data.length === 0 ? (
                <li className="text-muted-foreground py-4 text-xs">
                  No custom fields yet.
                </li>
              ) : null}
              {fields.data.map((field) => (
                <FieldItem canManage={canManage} field={field} key={field.id} />
              ))}
            </ul>
          ) : (
            <Loader />
          )}
        </div>
      </div>
    </div>
  );
}
