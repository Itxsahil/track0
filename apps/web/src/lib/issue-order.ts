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

/**
 * Groups issues by state id, each group in board order, or in the order
 * given when the server already sorted them (a query with sort:).
 */
export function groupByState(
  issues: Issue[],
  keepOrder = false
): Map<string, Issue[]> {
  const groups = new Map<string, Issue[]>();
  const ordered = keepOrder ? issues : [...issues].sort(bySortOrder);
  for (const issue of ordered) {
    const group = groups.get(issue.stateId);
    if (group) {
      group.push(issue);
    } else {
      groups.set(issue.stateId, [issue]);
    }
  }
  return groups;
}
