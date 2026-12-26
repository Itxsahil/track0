"use client";

import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";

import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

/** Long enough to skip issues the pointer only passes over. */
const INTENT_MS = 80;
/** Pointing at the same issue again soon doesn't ask again. */
const FRESH_MS = 30_000;

interface IssueRef {
  id: string;
  identifier: string;
}

/** What the issue page asks the API for, on top of the synced issue. */
function prefetchIssue(
  queryClient: QueryClient,
  workspaceId: string,
  { id, identifier }: IssueRef
) {
  // Only a head start: the page asks again, and reports what fails then.
  const options = {
    staleTime: FRESH_MS,
    retry: false,
    meta: { silent: true },
  };
  const input = { workspaceId, issueId: id };
  queryClient.prefetchQuery({
    ...orpc.issues.get.queryOptions({ input: { workspaceId, identifier } }),
    ...options,
  });
  queryClient.prefetchQuery({
    ...orpc.issues.activity.queryOptions({ input }),
    ...options,
  });
  queryClient.prefetchQuery({
    ...orpc.comments.list.queryOptions({ input }),
    ...options,
  });
  queryClient.prefetchQuery({
    ...orpc.issues.relations.queryOptions({ input }),
    ...options,
  });
  queryClient.prefetchQuery({
    ...orpc.issues.pullRequests.queryOptions({ input }),
    ...options,
  });
}

/**
 * Handlers for a link to an issue: resting the pointer or the focus on it
 * loads what its page needs, so the page is ready by the click.
 */
export function usePrefetchIssue({ id, identifier }: IssueRef) {
  const queryClient = useQueryClient();
  const { workspace } = useWorkspace();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useMemo(() => {
    const cancel = () => clearTimeout(timer.current);
    const start = () => {
      cancel();
      timer.current = setTimeout(
        () => prefetchIssue(queryClient, workspace.id, { id, identifier }),
        INTENT_MS
      );
    };
    return {
      onPointerEnter: start,
      onPointerLeave: cancel,
      onFocus: start,
      onBlur: cancel,
    };
  }, [queryClient, workspace.id, id, identifier]);
}
