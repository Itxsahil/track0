"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Checkbox } from "@track0/ui/components/checkbox";
import { Input } from "@track0/ui/components/input";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type Value = string | number | boolean | null;

interface Field {
  id: string;
  name: string;
  options: { color: string; id: string; name: string }[];
  type: "text" | "number" | "select" | "date" | "checkbox" | "url";
}

/** A text box that saves when it loses focus or on Enter. */
function SavingInput({
  label,
  type,
  value,
  onSave,
}: {
  label: string;
  onSave: (next: string) => void;
  type: "text" | "number" | "url";
  value: string;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <Input
      aria-label={label}
      className="h-7"
      inputMode={type === "number" ? "decimal" : undefined}
      onBlur={() => {
        if (draft.trim() !== value) {
          onSave(draft.trim());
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
  onSave,
}: {
  field: Field;
  onSave: (next: Value) => void;
  value: Value;
}) {
  switch (field.type) {
    case "checkbox":
      return (
        <Checkbox
          aria-label={field.name}
          checked={value === true}
          onCheckedChange={(checked) => onSave(checked)}
        />
      );
    case "date":
      return (
        <Input
          aria-label={field.name}
          className="h-7"
          onChange={(event) => onSave(event.target.value || null)}
          type="date"
          value={typeof value === "string" ? value : ""}
        />
      );
    case "select": {
      const chosen = field.options.find((option) => option.id === value);
      return (
        <span className="flex items-center gap-1.5">
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: chosen?.color ?? "transparent" }}
          />
          <select
            aria-label={field.name}
            className="border-input bg-background h-7 w-full rounded-md border px-1 text-xs"
            onChange={(event) => onSave(event.target.value || null)}
            value={typeof value === "string" ? value : ""}
          >
            <option value="">None</option>
            {field.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </span>
      );
    }
    case "url":
      return (
        <span className="flex items-center gap-1">
          <SavingInput
            key={String(value)}
            label={field.name}
            onSave={(next) => onSave(next || null)}
            type="url"
            value={typeof value === "string" ? value : ""}
          />
          {typeof value === "string" ? (
            <a
              aria-label={`Open ${field.name}`}
              className="text-muted-foreground hover:text-foreground"
              href={value}
              rel="noopener noreferrer"
              target="_blank"
            >
              <ExternalLinkIcon className="size-3.5" />
            </a>
          ) : null}
        </span>
      );
    default:
      return (
        <SavingInput
          key={String(value)}
          label={field.name}
          onSave={(next) => onSave(next || null)}
          type={field.type === "number" ? "number" : "text"}
          value={value === null ? "" : String(value)}
        />
      );
  }
}

/** The issue's custom fields, as rows of the properties sidebar. */
export function CustomFieldProperties({
  issue,
}: {
  issue: { id: string; teamId: string };
}) {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  const fields = useQuery(
    orpc.fields.list.queryOptions({
      input: { workspaceId: workspace.id, teamId: issue.teamId },
    })
  );
  const values = useQuery(
    orpc.fields.values.queryOptions({
      input: { workspaceId: workspace.id, issueId: issue.id },
    })
  );
  const set = useMutation({
    mutationFn: (change: { fieldId: string; value: Value }) =>
      client.fields.setValue({
        workspaceId: workspace.id,
        issueId: issue.id,
        ...change,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: orpc.fields.key() });
      queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  if (!(fields.data && values.data) || fields.data.length === 0) {
    return null;
  }
  const valueByField = new Map(
    values.data.map((row) => [row.fieldId, row.value])
  );
  return (
    <>
      {fields.data.map((field) => (
        <div
          className="grid grid-cols-[5rem_1fr] items-center gap-2 text-xs"
          key={field.id}
        >
          <span className="text-muted-foreground truncate" title={field.name}>
            {field.name}
          </span>
          <div className="min-w-0">
            <FieldEditor
              field={field}
              onSave={(value) => set.mutate({ fieldId: field.id, value })}
              value={valueByField.get(field.id) ?? null}
            />
          </div>
        </div>
      ))}
    </>
  );
}
