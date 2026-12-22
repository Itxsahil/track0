import { describe, expect, test } from "bun:test";

import type { Vocabulary } from "../src/lib/tql-suggest";
import { accept, suggest } from "../src/lib/tql-suggest";

const vocabulary: Vocabulary = {
  teams: [
    { key: "ENG", name: "Engineering" },
    { key: "OPS", name: "Ops" },
  ],
  states: ["Backlog", "In Progress", "In Review", "Done"],
  labels: ["Bug", "Feature", "Regression"],
  people: ["Ada Lovelace", "Bob Kahn"],
  projects: ["Launch"],
  cycles: ["7", "8"],
  fields: [
    { name: "Customer tier", type: "select", options: ["Gold", "Silver"] },
    { name: "Reviewed", type: "checkbox", options: [] },
  ],
};

const labels = (text: string, caret = text.length) =>
  suggest(text, caret, vocabulary)?.items.map((item) => item.label) ?? [];

/** Types text, takes the first suggestion, returns the result. */
function complete(text: string) {
  const found = suggest(text, text.length, vocabulary);
  const [first] = found?.items ?? [];
  if (!(found && first)) {
    return text;
  }
  return accept(text, text.length, found.from, first).text;
}

describe("query suggestions", () => {
  test("filter names before a colon, custom fields included", () => {
    expect(labels("la")).toEqual(["label:"]);
    expect(labels("assignee:me pr")).toEqual(["priority:", "project:"]);
    expect(labels("cust")).toEqual(["Customer tier:"]);
    expect(labels("")).toEqual([]);
    expect(complete("cust")).toBe('"Customer tier":');
  });

  test("values after a colon, for the filter being typed", () => {
    expect(labels("label:")).toEqual(["Bug", "Feature", "Regression", "none"]);
    expect(labels("label:bug,re")).toEqual(["Regression"]);
    expect(labels("state:in")).toEqual(["In Progress", "In Review"]);
    expect(labels("assignee:")).toEqual([
      "me",
      "none",
      "Ada Lovelace",
      "Bob Kahn",
    ]);
    expect(labels("team:")).toEqual(["ENG", "OPS"]);
    expect(labels("is:bl")).toEqual(["blocked", "blocking"]);
    expect(labels("due:<+")).toEqual(["+7d", "+30d"]);
    expect(labels('"customer tier":')).toEqual(["Gold", "Silver", "none"]);
    expect(labels("reviewed:")).toEqual(["yes", "no"]);
    expect(labels("-label:f")).toEqual(["Feature"]);
    expect(labels("(team:ENG OR label:")).toContain("Bug");
  });

  test("completing quotes what needs it and moves on", () => {
    expect(complete("state:in")).toBe('state:"In Progress" ');
    expect(complete("assignee:ad")).toBe('assignee:"Ada Lovelace" ');
    expect(complete("label:bug,re")).toBe("label:bug,Regression ");
    expect(complete("is:ope")).toBe("is:open ");
  });

  test("works in the middle of a query", () => {
    const text = "label:bu is:open";
    const found = suggest(text, 8, vocabulary);
    const [first] = found?.items ?? [];
    expect(first?.label).toBe("Bug");
    if (found && first) {
      expect(accept(text, 8, found.from, first)).toEqual({
        text: "label:Bug is:open",
        caret: 10,
      });
    }
  });

  test("nothing once a value is complete", () => {
    expect(labels("label:Bug")).toEqual([]);
    expect(labels("label:")).not.toContain("label:");
  });
});
