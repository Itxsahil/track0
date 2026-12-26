"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { Skeleton } from "@track0/ui/components/skeleton";
import {
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import type { FieldStart } from "@/components/field-dialog";
import { FIELD_TYPES, FieldDialog } from "@/components/field-dialog";
import { PageHeader } from "@/components/page-header";
import { canManageMembers } from "@/lib/member-permissions";
import type { CustomField } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

/** Common fields, offered while there are none. */
const SUGGESTIONS: FieldStart[] = [
  {
    name: "Severity",
    type: "select",
    options: ["Critical", "Major", "Minor"],
  },
  { name: "Customer", type: "text" },
  { name: "Story points", type: "number" },
];

function FieldItem({
  field,
  canManage,
}: {
  field: CustomField;
  canManage: boolean;
}) {
  const { workspace, teams } = useWorkspace();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () =>
      client.fields.delete({ workspaceId: workspace.id, fieldId: field.id }),
    onSuccess: () => {
      toast.success(`Deleted ${field.name}`);
      return queryClient.invalidateQueries({ queryKey: orpc.fields.key() });
    },
    onError: (error) => toast.error(error.message),
  });
  const { icon: Icon, label } = FIELD_TYPES[field.type];
  const scope = field.teamId
    ? `${teams.find((entry) => entry.id === field.teamId)?.name ?? "One team"} only`
    : "Every team";

  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className="bg-muted text-muted-foreground flex size-8 shrink-0 items-center justify-center rounded-md">
        <Icon aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{field.name}</div>
        <div className="text-muted-foreground text-xs">
          {label} · {scope}
        </div>
        {field.type === "select" ? (
          <ul
            aria-label={`Options of ${field.name}`}
            className="mt-2 flex flex-wrap gap-1.5"
          >
            {field.options.map((option) => (
              <li
                className="flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs"
                key={option.id}
              >
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: option.color }}
                />
                <span className="truncate">{option.name}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {canManage ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`More actions for ${field.name}`}
                disabled={remove.isPending}
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <MoreHorizontalIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-40">
            <DropdownMenuItem onClick={() => setEditing(true)}>
              <PencilIcon />
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => setConfirming(true)}
              variant="destructive"
            >
              <Trash2Icon />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <FieldDialog field={field} onOpenChange={setEditing} open={editing} />
      <ConfirmDialog
        action="Delete field"
        description="This also deletes its value on every issue. It can't be undone."
        onConfirm={() => remove.mutate()}
        onOpenChange={setConfirming}
        open={confirming}
        title={`Delete ${field.name}?`}
      />
    </li>
  );
}

function NoFields({
  canManage,
  onStart,
}: {
  canManage: boolean;
  onStart: (start: FieldStart) => void;
}) {
  return (
    <div className="grid justify-items-center gap-4 rounded-lg border border-dashed px-6 py-12 text-center">
      <span className="bg-muted flex size-10 items-center justify-center rounded-lg">
        <SlidersHorizontalIcon aria-hidden className="size-5" />
      </span>
      <div className="grid gap-1">
        <h2 className="text-sm font-medium">No custom fields yet</h2>
        <p className="text-muted-foreground max-w-sm text-sm text-balance">
          {canManage
            ? "Track what matters to your team. Start with a common one, or make your own."
            : "Workspace owners and admins can add them."}
        </p>
      </div>
      {canManage ? (
        <div className="flex flex-wrap justify-center gap-2">
          {SUGGESTIONS.map((suggestion) => {
            const { icon: Icon } = FIELD_TYPES[suggestion.type];
            return (
              <Button
                key={suggestion.name}
                onClick={() => onStart(suggestion)}
                size="sm"
                variant="outline"
              >
                <Icon />
                {suggestion.name}
              </Button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export default function CustomFieldsPage() {
  const { workspace, me, members } = useWorkspace();
  const canManage = canManageMembers(
    members.find((entry) => entry.id === me.id)?.role ?? ""
  );
  const [creating, setCreating] = useState(false);
  const [start, setStart] = useState<FieldStart>();
  const create = (from?: FieldStart) => {
    setStart(from);
    setCreating(true);
  };
  const fields = useQuery(
    orpc.fields.list.queryOptions({ input: { workspaceId: workspace.id } })
  );

  return (
    <div>
      <PageHeader title="Custom fields">
        {canManage ? (
          <Button onClick={() => create()} size="sm">
            <PlusIcon />
            New field
          </Button>
        ) : null}
      </PageHeader>
      <div className="mx-auto grid w-full max-w-3xl grid-cols-1 gap-6 p-4 md:p-6">
        <p className="text-muted-foreground text-sm">
          Extra details on your issues. They show in each issue's sidebar and
          history, and in webhooks.
          {canManage || members.length === 0
            ? ""
            : " Only owners and admins can change them."}
        </p>
        {fields.data?.length === 0 ? (
          <NoFields canManage={canManage} onStart={create} />
        ) : null}
        {fields.data && fields.data.length > 0 ? (
          <ul className="bg-card divide-y rounded-lg border">
            {fields.data.map((field) => (
              <FieldItem canManage={canManage} field={field} key={field.id} />
            ))}
          </ul>
        ) : null}
        {fields.data || fields.isError ? null : (
          <Skeleton className="h-32 rounded-lg" />
        )}
        {fields.isError && !fields.data ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border p-4 text-sm">
            <span>Couldn't load the fields. {fields.error.message}</span>
            <Button
              onClick={() => fields.refetch()}
              size="sm"
              variant="outline"
            >
              Try again
            </Button>
          </div>
        ) : null}
      </div>
      <FieldDialog onOpenChange={setCreating} open={creating} start={start} />
    </div>
  );
}
