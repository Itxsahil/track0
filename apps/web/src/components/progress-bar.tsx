interface ProgressCounts {
  completedCount: number;
  issueCount: number;
  startedCount: number;
}

/**
 * Done issues as a bar, with started ones shaded after them. Used for
 * cycles, projects and milestones.
 */
export function ProgressBar({ counts }: { counts: ProgressCounts }) {
  const share = (count: number) =>
    counts.issueCount === 0 ? 0 : count / counts.issueCount;
  const done = share(counts.completedCount);
  const started = share(counts.startedCount);
  return (
    <span className="grid gap-1">
      <span
        aria-label={`${counts.completedCount} of ${counts.issueCount} issues done`}
        aria-valuemax={counts.issueCount}
        aria-valuemin={0}
        aria-valuenow={counts.completedCount}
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
        {counts.completedCount} of {counts.issueCount} done
        {counts.issueCount > 0 ? ` · ${Math.round(done * 100)}%` : ""}
      </span>
    </span>
  );
}
