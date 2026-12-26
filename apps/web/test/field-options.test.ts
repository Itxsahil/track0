import { describe, expect, test } from "bun:test";

import {
  filledOptions,
  newOption,
  optionsProblem,
} from "../src/lib/field-options";

const saved = (id: string, name: string) => ({ ...newOption(0, name), id });

describe("select field options", () => {
  test("leaves out blank new rows, and the editing key", () => {
    const options = [saved("a", " High "), newOption(1)];
    expect(filledOptions(options)).toEqual([
      { id: "a", name: "High", color: "#ef4444" },
    ]);
    expect(optionsProblem(options)).toBeNull();
  });

  test("clearing a saved option's name is a problem, not a removal", () => {
    expect(optionsProblem([saved("a", ""), newOption(1, "Low")])).toBe(
      "Every option needs a name"
    );
  });

  test("needs an option, and no name twice", () => {
    expect(optionsProblem([newOption(0)])).toBe("Add at least one option");
    expect(optionsProblem([newOption(0, "Low"), newOption(1, "low ")])).toBe(
      "“low” is listed twice"
    );
  });
});
