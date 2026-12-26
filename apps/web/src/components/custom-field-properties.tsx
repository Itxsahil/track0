"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Checkbox } from "@track0/ui/components/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Input } from "@track0/ui/components/input";
import { Skeleton } from "@track0/ui/components/skeleton";
import { cn } from "@track0/ui/lib/utils";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { DatePicker } from "@/components/date-picker";
import { triggerButton } from "@/components/issue-pickers";
import { Property } from "@/components/property";
import type { CustomField, Issue, IssueDetail } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type Value = string | number | boolean | null;

const NONE = "__none__";

/** An option's color, or an empty ring when nothing is chosen. */
function OptionDot({ color }: { color?: string }) {
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center"
    >
      <span
        className={cn(
          "size-2.5 rounded-full",
          !color && "border-muted-foreground/60 border border-dashed"
        )}
        style={{ backgroundColor: color }}
      />
    </span>
  );
}

function OptionPicker({
  field,
  value,
  onChange,
}: {
  field: CustomField;
  value: Value;
  onChange: (optionId: string | null) => void;
}) {
  const chosen = field.options.find((option) => option.id === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={triggerButton(
          "full",
          `${field.name}: ${chosen?.name ?? "None"}`
        )}
      >
        <OptionDot color={chosen?.color} />
        <span className={cn("truncate", !chosen && "text-muted-foreground")}>
          {chosen?.name ?? "None"}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-h-80 max-w-72 min-w-44">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{field.name}</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(next) =>
              onChange(next === NONE ? null : String(next))
            }
            value={chosen?.id ?? NONE}
          >
            <DropdownMenuRadioItem value={NONE}>
              <OptionDot />
              None
            </DropdownMenuRadioItem>
            {field.options.map((option) => (
              <DropdownMenuRadioItem key={option.id} value={option.id}>
                <OptionDot color={option.color} />
                <span className="truncate">{option.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Reads as plain text until it's pointed at or focused. Saves when it
 * loses focus or on Enter.
 */
function SavingInput({
  label,
  type,
  value,
  onSave,
}: {
  label: string;
  onSave: (next: string | null) => void;
  type: "text" | "number" | "url";
  value: string;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <Input
      aria-label={label}
      className="hover:bg-muted focus-visible:bg-background h-8 truncate border-transparent font-medium shadow-none placeholder:font-normal dark:bg-transparent"
      inputMode={type === "number" ? "decimal" : undefined}
      onBlur={() => {
        const next = draft.trim();
        if (next !== value) {
          onSave(next || null);
        }
      }}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        }
      }}
      placeholder="Empty"
      type={type === "url" ? "url" : "text"}
      value={draft}
    />
  );
}

function FieldEditor({
  field,
  value,
  saving,
  onSave,
}: {
  field: CustomField;
  onSave: (next: Value) => void;
  /** The value on its way to the server, if there is one. */
  saving?: Value;
  value: Value;
}) {
  // Choices show at once. Typed text waits, so a refused value stays in
  // the box to be corrected.
  const shown = saving === undefined ? value : saving;
  switch (field.type) {
    case "checkbox":
      return (
        <span className="flex h-8 items-center px-2.5">
          <Checkbox
            aria-label={field.name}
            checked={shown === true}
            onCheckedChange={(checked) => onSave(checked)}
          />
        </span>
      );
    case "date":
      return (
        <DatePicker
          label={field.name}
          onChange={onSave}
          placeholder="No date"
          value={typeof shown === "string" ? shown : null}
        />
      );
    case "select":
      return <OptionPicker field={field} onChange={onSave} value={shown} />;
    default: {
      const text = value === null ? "" : String(value);
      return (
        <span className="flex items-center gap-1">
          <SavingInput
            key={text}
            label={field.name}
            onSave={onSave}
            type={field.type}
            value={text}
          />
          {field.type === "url" && text ? (
            <a
              aria-label={`Open ${field.name}`}
              className="text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring/50 flex size-8 shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-3"
              href={text}
              rel="noopener noreferrer"
              target="_blank"
            >
              <ExternalLinkIcon className="size-4" />
            </a>
          ) : null}
        </span>
      );
    }
  }
}

function FieldProperty({
  issueId,
  field,
  value,
}: {
  field: CustomField;
  issueId: string;
  value: Value;
}) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const set = useMutation({
    mutationFn: (next: Value) =>
      client.fields.setValue({
        workspaceId: workspace.id,
        issueId,
        fieldId: field.id,
        value: next,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.issues.list.key() });
      queryClient.invalidateQueries({ queryKey: orpc.issues.activity.key() });
      // Waited for, so the old value doesn't flash back in between.
      return queryClient.invalidateQueries({ queryKey: orpc.issues.get.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  return (
    <Property label={field.name}>
      <FieldEditor
        field={field}
        onSave={(next) => set.mutate(next)}
        saving={set.isPending ? set.variables : undefined}
        value={value}
      />
    </Property>
  );
}

/**
 * The issue's custom fields, as rows of the properties sidebar. Their
 * values don't sync, so until they load each row keeps its place.
 */
export function CustomFieldProperties({
  issue,
  fieldValues,
}: {
  issue: Issue;
  fieldValues: IssueDetail["fieldValues"] | undefined;
}) {
  const { fields } = useWorkspace();
  const values = fieldValues
    ? new Map(fieldValues.map((row) => [row.fieldId, row.value]))
    : undefined;
  return fields
    .filter((field) => !field.teamId || field.teamId === issue.teamId)
    .map((field) =>
      values ? (
        <FieldProperty
          field={field}
          issueId={issue.id}
          key={`${issue.id}:${field.id}`}
          value={values.get(field.id) ?? null}
        />
      ) : (
        <Property key={`${issue.id}:${field.id}`} label={field.name}>
          <Skeleton className="mx-2.5 h-4 w-20" />
        </Property>
      )
    );
}
