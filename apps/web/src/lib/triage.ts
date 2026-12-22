import { useQuery } from "@tanstack/react-query";

import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

/** Issues waiting in each team's triage queue, by team id. */
export function useTriageCounts() {
  const { workspace, ready } = useWorkspace();
  return useQuery({
    ...orpc.triage.counts.queryOptions({
      input: { workspaceId: workspace.id },
    }),
    enabled: ready,
  });
}
