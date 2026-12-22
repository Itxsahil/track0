"use client";

import { useQuery } from "@tanstack/react-query";

import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

/** The filters a view keeps, in the order the server stores them. */
const VIEW_PARAMS = ["assignee", "priority", "label", "q", "view"] as const;

/** The same normalization the server applies, so views compare equal. */
export function viewQueryFrom(params: URLSearchParams): string {
  const kept = new URLSearchParams();
  for (const name of VIEW_PARAMS) {
    const value = params.get(name);
    if (value) {
      kept.set(name, value);
    }
  }
  return kept.toString();
}

/** Shared views and the signed-in person's private ones. */
export function useViews() {
  const { workspace } = useWorkspace();
  return useQuery(
    orpc.views.list.queryOptions({ input: { workspaceId: workspace.id } })
  );
}
