"use client";

import type { Zero } from "@rocicorp/zero";
import { ZeroContext } from "@rocicorp/zero/react";
import type { QueryClient } from "@tanstack/react-query";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { mutators } from "@track0/zero";
import { use } from "react";
import { toast } from "sonner";

import type { Issue } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

function isIssue(value: unknown): value is Issue {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    "identifier" in value
  );
}

/**
 * Applies a change to every cached copy of an issue (lists and detail
 * pages) right away, and returns a function that undoes it.
 */
async function patchCachedIssue(
  queryClient: QueryClient,
  issueId: string,
  patch: Partial<Issue>
) {
  const queryKey = orpc.issues.key();
  await queryClient.cancelQueries({ queryKey });
  const snapshot = queryClient.getQueriesData<unknown>({ queryKey });
  queryClient.setQueriesData<unknown>({ queryKey }, (old: unknown) => {
    if (Array.isArray(old)) {
      return old.map((item: unknown) =>
        isIssue(item) && item.id === issueId ? { ...item, ...patch } : item
      );
    }
    if (isIssue(old) && old.id === issueId) {
      return { ...old, ...patch };
    }
    return old;
  });
  return () => {
    for (const [key, data] of snapshot) {
      queryClient.setQueryData(key, data);
    }
  };
}

interface IssueMutationVariables<TInput> {
  input: TInput;
  /** Extra fields to show right away, such as the new state's name. */
  optimistic?: Partial<Issue>;
}

type MutateRequest = Parameters<Zero["mutate"]>[0];

export interface IssueMutation<TInput> {
  mutate: (variables: IssueMutationVariables<TInput>) => void;
}

/**
 * Sends a change through Zero: its copy in the browser changes at once,
 * and the server runs the same service the API does. Pages that still
 * read from the API get the change in their cache too, and refetch once
 * the server has it.
 */
function sendThroughZero<TInput extends { issueId: string }>(
  zero: Zero,
  queryClient: QueryClient,
  request: MutateRequest,
  input: TInput,
  patch: Partial<Issue>
) {
  const result = zero.mutate(request);
  const undo = patchCachedIssue(queryClient, input.issueId, patch);
  result.server
    .then(async (outcome) => {
      if (outcome.type === "error") {
        (await undo)();
        toast.error(outcome.error.message);
      }
      await queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
    })
    .catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
}

function useIssueMutation<TInput extends { issueId: string }>(
  mutate: (input: TInput & { workspaceId: string }) => Promise<unknown>,
  toPatch: (input: TInput) => Partial<Issue>,
  toRequest: (input: TInput & { workspaceId: string }) => MutateRequest
): IssueMutation<TInput> {
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const zero = use(ZeroContext);
  const viaApi = useMutation({
    mutationFn: ({ input }: IssueMutationVariables<TInput>) =>
      mutate({ ...input, workspaceId: workspace.id }),
    onMutate: async ({ input, optimistic }) => ({
      undo: await patchCachedIssue(queryClient, input.issueId, {
        ...toPatch(input),
        ...optimistic,
      }),
    }),
    onError: (error, _variables, context) => {
      context?.undo();
      toast.error(error.message);
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: orpc.issues.key() }),
  });
  if (!zero) {
    return viaApi;
  }
  return {
    mutate: ({ input, optimistic }) =>
      sendThroughZero(
        zero,
        queryClient,
        toRequest({ ...input, workspaceId: workspace.id }),
        input,
        { ...toPatch(input), ...optimistic }
      ),
  };
}

type UpdateInput = Omit<
  Parameters<typeof client.issues.update>[0],
  "workspaceId"
>;

/** Updates issue fields; pass `optimistic` for derived fields like stateName. */
export function useUpdateIssue() {
  return useIssueMutation<UpdateInput>(
    (input) => client.issues.update(input),
    ({ issueId: _id, ...fields }) => fields,
    (input) => mutators.issue.update(input)
  );
}

type MoveInput = Omit<Parameters<typeof client.issues.move>[0], "workspaceId">;

export function useMoveIssue() {
  return useIssueMutation<MoveInput>(
    (input) => client.issues.move(input),
    ({ stateId }) => (stateId ? { stateId } : {}),
    (input) => mutators.issue.move(input)
  );
}

type LabelsInput = Omit<
  Parameters<typeof client.issues.setLabels>[0],
  "workspaceId"
>;

export function useSetIssueLabels() {
  return useIssueMutation<LabelsInput>(
    (input) => client.issues.setLabels(input),
    ({ labelIds }) => ({ labelIds }),
    (input) => mutators.issue.setLabels(input)
  );
}

type ArchiveInput = Omit<
  Parameters<typeof client.issues.setArchived>[0],
  "workspaceId"
>;

export function useArchiveIssue() {
  return useIssueMutation<ArchiveInput>(
    (input) => client.issues.setArchived(input),
    ({ archived }) => ({ archivedAt: archived ? new Date() : null }),
    (input) => mutators.issue.setArchived(input)
  );
}
