import { cycleProgress } from "@/lib/cycles";
import type { Cycle } from "@/lib/types";

/** Done issues as a bar, with started ones shaded after them. */
export function CycleProgressBar({
  cycle,
}: {
  cycle: Pick<Cycle, "issueCount" | "completedCount" | "startedCount">;
}) {
  const done = cycleProgress(cycle);
  const started =
    cycle.issueCount === 0 ? 0 : cycle.startedCount / cycle.issueCount;
  return (
    <span className="grid gap-1">
      <span
        aria-label={`${cycle.completedCount} of ${cycle.issueCount} issues done`}
        aria-valuemax={cycle.issueCount}
        aria-valuemin={0}
        aria-valuenow={cycle.completedCount}
        className="bg-muted flex h-1.5 w-full overflow-hidden"
        role="progressbar"
      >
        <span className="bg-primary" style={{ width: `${done * 100}%` }} />
        <span
          className="bg-primary/35"
          style={{ width: `${started * 100}%` }}
        />
      </span>
      <span className="text-muted-foreground text-[11px]">
        {cycle.completedCount} of {cycle.issueCount} done
        {cycle.issueCount > 0 ? ` · ${Math.round(done * 100)}%` : ""}
      </span>
    </span>
  );
}
