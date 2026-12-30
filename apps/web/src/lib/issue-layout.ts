export type IssueLayout = "list" | "board";

/** Anything but a saved "board" means the list, the default. */
export function parseIssueLayout(value: string | null): IssueLayout {
  return value === "board" ? "board" : "list";
}
