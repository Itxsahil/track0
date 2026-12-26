/*
 * The sidebar's width rules and saved layout, kept free of the browser so
 * they can be tested on their own. The hook that uses them is in
 * sidebar-layout.ts.
 */

/** Sidebar widths in pixels: the range it can be dragged to, and the strip it collapses to. */
export const SIDEBAR_WIDTH = {
  min: 200,
  max: 400,
  default: 240,
  collapsed: 52,
};

/** How far one arrow key press moves the sidebar's edge. */
export const SIDEBAR_KEY_STEP = 16;

/** Other parts of the app (the command menu) toggle the sidebar with this event. */
export const TOGGLE_SIDEBAR_EVENT = "track0:toggle-sidebar";

/** Where the layout is remembered in this browser. */
export const SIDEBAR_STORAGE_KEY = "track0:sidebar";

export interface SidebarLayout {
  collapsed: boolean;
  width: number;
}

export const DEFAULT_SIDEBAR_LAYOUT: SidebarLayout = {
  collapsed: false,
  width: SIDEBAR_WIDTH.default,
};

/** A width the sidebar can have, rounded to whole pixels. */
export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) {
    return SIDEBAR_WIDTH.default;
  }
  return Math.round(
    Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width))
  );
}

/** The saved layout, or the default for anything missing or malformed. */
export function parseSidebarLayout(saved: string | null): SidebarLayout {
  if (!saved) {
    return DEFAULT_SIDEBAR_LAYOUT;
  }
  try {
    const value: unknown = JSON.parse(saved);
    if (typeof value !== "object" || value === null) {
      return DEFAULT_SIDEBAR_LAYOUT;
    }
    const collapsed = Reflect.get(value, "collapsed");
    const width = Reflect.get(value, "width");
    return {
      collapsed: collapsed === true,
      width: clampSidebarWidth(
        typeof width === "number" ? width : SIDEBAR_WIDTH.default
      ),
    };
  } catch {
    return DEFAULT_SIDEBAR_LAYOUT;
  }
}
