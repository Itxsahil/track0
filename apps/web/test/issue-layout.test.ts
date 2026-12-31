import { describe, expect, test } from "bun:test";

import { parseIssueLayout } from "../src/lib/issue-layout";

describe("a team's saved layout", () => {
  test("opens the board or list that was saved", () => {
    expect(parseIssueLayout("board")).toBe("board");
    expect(parseIssueLayout("list")).toBe("list");
  });

  test("falls back to the list when nothing usable was saved", () => {
    expect(parseIssueLayout(null)).toBe("list");
    expect(parseIssueLayout("timeline")).toBe("list");
  });
});
