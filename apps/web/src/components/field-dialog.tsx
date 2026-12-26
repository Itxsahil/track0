"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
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
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import type { LucideIcon } from "lucide-react";
import {
  CalendarIcon,
  ChevronDownIcon,
  HashIcon,
  LinkIcon,
  ListIcon,
  PlusIcon,
  SquareCheckIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ColorPicker } from "@/components/color-picker";
import type { OptionDraft } from "@/lib/field-options";
import { filledOptions, newOption, optionsProblem } from "@/lib/field-options";
import type { CustomField } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type FieldType = CustomField["type"];

export const FIELD_TYPES: Record<
  FieldType,
  { hint: string; icon: LucideIcon; label: string }
> = {
  select: { label: "Select", hint: "One from a list", icon: ListIcon },
  text: { label: "Text", hint: "A short note", icon: TypeIcon },
  number: { label: "Number", hint: "Points, cost", icon: HashIcon },
  date: { label: "Date", hint: "A day", icon: CalendarIcon },
  checkbox: { label: "Checkbox", hint: "Yes or no", icon: SquareCheckIcon },
  url: { label: "Link", hint: "A web address", icon: LinkIcon },
};
const TYPE_ORDER = [
  "select",
  "text",
  "number",
  "date",
  "checkbox",
  "url",
] as const satisfies readonly FieldType[];

const ALL_TEAMS = "all";

/** What a new field starts with, for the suggestions on an empty page. */
export interface FieldStart {
  name: string;
  options?: string[];
  type: FieldType;
}

function TypePicker({
  value,
  onChange,
}: {
  value: FieldType;
  onChange: (type: FieldType) => void;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">Type</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {TYPE_ORDER.map((type) => {
          const { icon: Icon, label, hint } = FIELD_TYPES[type];
          return (
            <label
              className="hover:bg-muted/50 has-checked:border-brand has-checked:bg-accent has-focus-visible:ring-ring/50 relative flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2.5 has-focus-visible:ring-3"
              key={type}
            >
              <input
                checked={value === type}
                className="sr-only"
                name="field-type"
                onChange={() => onChange(type)}
                type="radio"
              />
              <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="grid gap-0.5">
                <span className="text-sm leading-snug font-medium">
                  {label}
                </span>
                <span className="text-muted-foreground text-xs">{hint}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Rows of option color and name. Enter adds the next one. */
function OptionsEditor({
  options,
  onChange,
}: {
  options: OptionDraft[];
  onChange: (next: OptionDraft[]) => void;
}) {
  // The row to put the cursor in once it's there.
  const [added, setAdded] = useState<string | null>(null);
  const update = (key: string, change: Partial<OptionDraft>) =>
    onChange(
      options.map((entry) =>
        entry.key === key ? { ...entry, ...change } : entry
      )
    );
  const add = () => {
    const next = newOption(options.length);
    setAdded(next.key);
    onChange([...options, next]);
  };

  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">Options</legend>
      <div className="grid gap-2">
        {options.map((option, index) => (
          <div className="flex items-center gap-2" key={option.key}>
            <ColorPicker
              label={`Color of option ${index + 1}`}
              onChange={(color) => update(option.key, { color })}
              value={option.color}
            />
            <Input
              aria-label={`Option ${index + 1}`}
              autoFocus={option.key === added}
              className="h-8"
              maxLength={40}
              onChange={(event) =>
                update(option.key, { name: event.target.value })
              }
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  if (option.name.trim()) {
                    add();
                  }
                }
              }}
              placeholder="Option name"
              value={option.name}
            />
            <Button
              aria-label={`Remove option ${option.name || index + 1}`}
              disabled={options.length === 1}
              onClick={() =>
                onChange(options.filter((entry) => entry.key !== option.key))
              }
              size="icon-sm"
              variant="ghost"
            >
              <XIcon />
            </Button>
          </div>
        ))}
        <Button
          className="justify-self-start"
          onClick={add}
          size="sm"
          variant="ghost"
        >
          <PlusIcon />
          Add option
        </Button>
      </div>
    </fieldset>
  );
}

function TeamPicker({
  teamId,
  onChange,
}: {
  teamId: string | null;
  onChange: (teamId: string | null) => void;
}) {
  const { teams } = useWorkspace();
  const label =
    teams.find((entry) => entry.id === teamId)?.name ?? "Every team";
  return (
    <div className="grid gap-1.5">
      <span className="text-sm font-medium">Shown on issues in</span>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`Shown on issues in: ${label}`}
              className="justify-between"
              variant="outline"
            />
          }
        >
          {label}
          <ChevronDownIcon className="text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-72 min-w-56">
          <DropdownMenuRadioGroup
            onValueChange={(value) =>
              onChange(value === ALL_TEAMS ? null : String(value))
            }
            value={teamId ?? ALL_TEAMS}
          >
            <DropdownMenuRadioItem value={ALL_TEAMS}>
              Every team
            </DropdownMenuRadioItem>
            {teams.map((entry) => (
              <DropdownMenuRadioItem key={entry.id} value={entry.id}>
                {entry.name} only
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function startingOptions(field?: CustomField, start?: FieldStart) {
  if (field) {
    return field.options.map((option) => ({ ...option, key: option.id }));
  }
  return (start?.options ?? [""]).map((name, index) => newOption(index, name));
}

function FieldForm({
  field,
  start,
  onDone,
}: {
  field?: CustomField;
  start?: FieldStart;
  onDone: () => void;
}) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const [name, setName] = useState(field?.name ?? start?.name ?? "");
  const [type, setType] = useState<FieldType>(
    field?.type ?? start?.type ?? "select"
  );
  const [teamId, setTeamId] = useState<string | null>(null);
  const [options, setOptions] = useState<OptionDraft[]>(() =>
    startingOptions(field, start)
  );
  const save = useMutation({
    mutationFn: async () => {
      const values = {
        workspaceId: workspace.id,
        name: name.trim(),
        options: type === "select" ? filledOptions(options) : undefined,
      };
      if (field) {
        await client.fields.update({ ...values, fieldId: field.id });
      } else {
        await client.fields.create({ ...values, type, teamId });
      }
    },
    onSuccess: () => {
      toast.success(field ? `Saved ${name.trim()}` : `Added ${name.trim()}`);
      queryClient.invalidateQueries({ queryKey: orpc.fields.key() });
      onDone();
    },
    onError: (error) => toast.error(error.message),
  });
  const problem = type === "select" ? optionsProblem(options) : null;
  const ready = Boolean(name.trim()) && !problem;
  const kept = new Set(options.map((option) => option.id));
  const removed = field?.options.filter((option) => !kept.has(option.id)) ?? [];
  // Say what's wrong once there's something to correct, not on a new form.
  const touched = Boolean(field) || filledOptions(options).length > 0;

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !save.isPending) {
          save.mutate();
        }
      }}
    >
      {/* Only this part scrolls, so the buttons stay in view. */}
      <div className="grid min-h-0 gap-5 overflow-y-auto p-6">
        <div className="grid gap-2">
          <DialogTitle>
            {field ? `Edit ${field.name}` : "New field"}
          </DialogTitle>
          <DialogDescription>
            {field
              ? "Renaming the field or its options keeps the values on issues."
              : "It appears in the sidebar of each issue."}
          </DialogDescription>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="field-name">Name</Label>
          <Input
            autoFocus
            id="field-name"
            maxLength={40}
            onChange={(event) => setName(event.target.value)}
            placeholder="Severity"
            value={name}
          />
        </div>
        {field ? null : <TypePicker onChange={setType} value={type} />}
        {type === "select" ? (
          <OptionsEditor onChange={setOptions} options={options} />
        ) : null}
        {field ? null : <TeamPicker onChange={setTeamId} teamId={teamId} />}
        {removed.length > 0 ? (
          <p className="text-destructive text-sm">
            Saving clears {removed.map((option) => option.name).join(", ")} from
            every issue that has it.
          </p>
        ) : null}
      </div>
      <DialogFooter className="border-t px-6 py-4">
        {problem && touched ? (
          <p className="text-muted-foreground mr-auto text-xs" role="status">
            {problem}
          </p>
        ) : null}
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button disabled={!ready || save.isPending} type="submit">
          {field ? "Save changes" : "Add field"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Adds a field, or edits one. Its type and team can't change afterwards. */
export function FieldDialog({
  field,
  start,
  open,
  onOpenChange,
}: {
  field?: CustomField;
  start?: FieldStart;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="flex flex-col gap-0 overflow-hidden p-0">
        <FieldForm
          field={field}
          onDone={() => onOpenChange(false)}
          start={start}
        />
      </DialogContent>
    </Dialog>
  );
}
