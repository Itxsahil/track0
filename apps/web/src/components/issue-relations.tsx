"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { PlusIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { StateIcon } from "@/lib/issue-meta";
import type { Issue, IssueRelation } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

const KIND_LABELS: Record<IssueRelation["kind"], string> = {
  blocked_by: "Blocked by",
  blocks: "Blocks",
  duplicate_of: "Duplicate of",
  duplicated_by: "Duplicated by",
  related: "Related to",
};

const KIND_ORDER: IssueRelation["kind"][] = [
  "blocked_by",
  "blocks",
  "duplicate_of",
  "duplicated_by",
  "related",
];

const NEW_KINDS = [
  { value: "blocked_by", label: "Blocked by" },
  { value: "blocks", label: "Blocks" },
  { value: "related", label: "Related to" },
  { value: "duplicate_of", label: "Duplicate of" },
] as const;

type NewKind = (typeof NEW_KINDS)[number]["value"];

function isNewKind(value: string): value is NewKind {
  return NEW_KINDS.some((kind) => kind.value === value);
}

function useRefresh() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
}

function AddRelation({ issue, onDone }: { issue: Issue; onDone: () => void }) {
  const { workspace } = useWorkspace();
  const refresh = useRefresh();
  const [kind, setKind] = useState<NewKind>("blocked_by");
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 150);
    return () => clearTimeout(timer);
  }, [text]);
  const results = useQuery({
    ...orpc.issues.search.queryOptions({
      input: { workspaceId: workspace.id, query, limit: 8 },
    }),
    enabled: query.length > 0,
    placeholderData: keepPreviousData,
  });
  const add = useMutation({
    mutationFn: (relatedIssueId: string) =>
      client.issues.addRelation({
        workspaceId: workspace.id,
        issueId: issue.id,
        relatedIssueId,
        kind,
      }),
    onSuccess: () => {
      refresh();
      onDone();
    },
    onError: (error) => toast.error(error.message),
  });
  const candidates = (results.data ?? []).filter(
    (candidate) => candidate.id !== issue.id
  );

  return (
    <div className="ring-foreground/10 grid gap-2 rounded-lg p-2 ring-1">
      <div className="flex items-center gap-2">
        <select
          aria-label="Relation"
          className="bg-transparent text-xs outline-none"
          onChange={(event) => {
            if (isNewKind(event.target.value)) {
              setKind(event.target.value);
            }
          }}
          value={kind}
        >
          {NEW_KINDS.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
        </select>
        <input
          aria-label="Find an issue"
          autoFocus
          className="placeholder:text-muted-foreground flex-1 bg-transparent text-sm outline-none"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              onDone();
            }
          }}
          placeholder="Search for an issue or type ENG-142"
          value={text}
        />
        <Button
          aria-label="Cancel"
          onClick={onDone}
          size="icon-xs"
          variant="ghost"
        >
          <XIcon />
        </Button>
      </div>
      {kind === "duplicate_of" ? (
        <p className="text-muted-foreground text-[11px]">
          This issue moves to the Duplicate state.
        </p>
      ) : null}
      {candidates.map((candidate) => (
        <button
          className="hover:bg-muted flex items-center gap-2 px-1 py-1 text-left text-sm"
          disabled={add.isPending}
          key={candidate.id}
          onClick={() => add.mutate(candidate.id)}
          type="button"
        >
          <StateIcon category={candidate.stateCategory} />
          <span className="text-muted-foreground w-16 shrink-0 font-mono text-xs">
            {candidate.identifier}
          </span>
          <span className="truncate">{candidate.title}</span>
        </button>
      ))}
    </div>
  );
}

/** Blocks, blocked by, duplicates and related issues, on an issue's page. */
export function IssueRelations({ issue }: { issue: Issue }) {
  const { workspace } = useWorkspace();
  const refresh = useRefresh();
  const [adding, setAdding] = useState(false);
  const relations = useQuery(
    orpc.issues.relations.queryOptions({
      input: { workspaceId: workspace.id, issueId: issue.id },
    })
  );
  const remove = useMutation({
    mutationFn: (relationId: string) =>
      client.issues.removeRelation({ workspaceId: workspace.id, relationId }),
    onSuccess: refresh,
    onError: (error) => toast.error(error.message),
  });
  const rows = [...(relations.data ?? [])].sort(
    (a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
  );

  return (
    <section className="grid grid-cols-1 gap-2">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-medium">Relations</h2>
        {issue.blockedByCount > 0 ? (
          <span className="text-xs text-orange-600 dark:text-orange-400">
            Blocked
          </span>
        ) : null}
        {adding ? null : (
          <Button
            className="ml-auto"
            onClick={() => setAdding(true)}
            size="sm"
            variant="ghost"
          >
            <PlusIcon /> Add relation
          </Button>
        )}
      </div>
      {adding ? (
        <AddRelation issue={issue} onDone={() => setAdding(false)} />
      ) : null}
      {rows.length > 0 ? (
        <ul className="grid grid-cols-1 gap-1">
          {rows.map((relation) => (
            <li
              className="group flex items-center gap-2 text-sm"
              key={relation.id}
            >
              <span className="text-muted-foreground w-24 shrink-0 text-xs">
                {KIND_LABELS[relation.kind]}
              </span>
              <StateIcon category={relation.issue.stateCategory} />
              <Link
                className="flex min-w-0 items-center gap-2 hover:underline"
                href={{
                  pathname: `/${workspace.slug}/issue/${relation.issue.identifier}`,
                }}
              >
                <span className="text-muted-foreground font-mono text-xs">
                  {relation.issue.identifier}
                </span>
                <span className="truncate">{relation.issue.title}</span>
              </Link>
              <Button
                aria-label={`Remove relation with ${relation.issue.identifier}`}
                className="ml-auto opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                onClick={() => remove.mutate(relation.id)}
                size="icon-xs"
                variant="ghost"
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
