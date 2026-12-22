"use client";

import { useQuery } from "@tanstack/react-query";

import { LineChart } from "@/components/charts";
import type { Cycle } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const dayFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const shortDate = (iso: string) =>
  dayFormat.format(new Date(`${iso}T00:00:00Z`));

/** Open issues and scope across a cycle, against a straight line to zero. */
export function CycleBurndown({ cycle }: { cycle: Cycle }) {
  const { workspace } = useWorkspace();
  const burndown = useQuery(
    orpc.insights.burndown.queryOptions({
      input: { workspaceId: workspace.id, cycleId: cycle.id },
    })
  );
  const points = burndown.data?.days;
  if (!points) {
    return null;
  }
  return (
    <LineChart
      label={(date) => `${shortDate(date)}, 00:00 UTC`}
      labels={points.map((point) => point.date)}
      reference={{
        key: "ideal",
        name: "Ideal",
        values: points.map((point) => point.ideal),
      }}
      series={[
        {
          key: "remaining",
          name: "Open",
          color: "var(--series-1)",
          values: points.map((point) => point.remaining),
        },
        {
          key: "scope",
          name: "Scope",
          color: "var(--series-2)",
          values: points.map((point) => point.scope),
        },
      ]}
      subtitle="Issues still open, and all issues in the cycle, at each midnight (UTC)"
      tick={shortDate}
      title="Burndown"
    />
  );
}
