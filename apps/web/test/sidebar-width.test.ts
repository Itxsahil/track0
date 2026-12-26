import { describe, expect, test } from "bun:test";

import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_LAYOUT,
  parseSidebarLayout,
  SIDEBAR_WIDTH,
} from "../src/lib/sidebar-width";

describe("sidebar layout", () => {
  test("keeps the width within its range, in whole pixels", () => {
    expect(clampSidebarWidth(120)).toBe(SIDEBAR_WIDTH.min);
    expect(clampSidebarWidth(900)).toBe(SIDEBAR_WIDTH.max);
    expect(clampSidebarWidth(287.6)).toBe(288);
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_WIDTH.default);
  });

  test("reads back what was saved", () => {
    expect(parseSidebarLayout('{"collapsed":true,"width":320}')).toEqual({
      collapsed: true,
      width: 320,
    });
  });

  test("falls back to the default for anything missing or broken", () => {
    expect(parseSidebarLayout(null)).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    expect(parseSidebarLayout("not json")).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    expect(parseSidebarLayout("42")).toEqual(DEFAULT_SIDEBAR_LAYOUT);
    expect(parseSidebarLayout('{"width":"wide"}')).toEqual(
      DEFAULT_SIDEBAR_LAYOUT
    );
    // Saved before a range change: pulled back within it.
    expect(parseSidebarLayout('{"collapsed":false,"width":9000}').width).toBe(
      SIDEBAR_WIDTH.max
    );
  });
});
