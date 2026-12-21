import type { Issue } from "@/lib/types";

/**
 * Board order. Sort keys are ASCII, so plain < matches the database's
 * COLLATE "C" byte order; localeCompare would not.
 */
export function bySortOrder(a: Issue, b: Issue): number {
  if (a.sortOrder === b.sortOrder) {
    return a.id < b.id ? -1 : 1;
  }
  return a.sortOrder < b.sortOrder ? -1 : 1;
}

/** Groups issues by state id, each group in board order. */
export function groupByState(issues: Issue[]): Map<string, Issue[]> {
  const groups = new Map<string, Issue[]>();
  for (const issue of [...issues].sort(bySortOrder)) {
    const group = groups.get(issue.stateId);
    if (group) {
      group.push(issue);
    } else {
      groups.set(issue.stateId, [issue]);
    }
  }
  return groups;
}
