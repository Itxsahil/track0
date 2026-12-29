import { describe, expect, test } from "bun:test";

import { finalSlug, toSlug, typedSlug } from "../src/lib/workspace-slug";

describe("workspace URLs", () => {
  test("are made from the name", () => {
    expect(toSlug("Acme Design")).toBe("acme-design");
    expect(toSlug("  Ünïcode & Co!  ")).toBe("n-code-co");
    expect(toSlug("x".repeat(60))).toHaveLength(40);
  });

  test("keep a dash while it's being typed", () => {
    let field = "acme";
    for (const key of "-2") {
      field = typedSlug(field + key);
    }
    expect(field).toBe("acme-2");
    expect(typedSlug("acme-")).toBe("acme-");
    expect(typedSlug("-acme")).toBe("acme");
    expect(typedSlug("Acme Studio")).toBe("acme-studio");
  });

  test("drop a dash left at either end", () => {
    expect(finalSlug("acme-")).toBe("acme");
    expect(finalSlug("acme-2")).toBe("acme-2");
    expect(finalSlug("-")).toBe("");
  });
});
