"use client";

import { useCallback, useEffect, useState } from "react";

import { isTypingTarget } from "@/lib/keyboard";
import type { SidebarLayout } from "@/lib/sidebar-width";
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_LAYOUT,
  parseSidebarLayout,
  SIDEBAR_STORAGE_KEY,
  TOGGLE_SIDEBAR_EVENT,
} from "@/lib/sidebar-width";

function readSaved(): SidebarLayout {
  try {
    return parseSidebarLayout(window.localStorage.getItem(SIDEBAR_STORAGE_KEY));
  } catch {
    // Storage can be off (private windows, blocked cookies).
    return DEFAULT_SIDEBAR_LAYOUT;
  }
}

/**
 * The sidebar's width and whether it's collapsed, remembered in this
 * browser. Toggles on "[" (as in Linear) and on TOGGLE_SIDEBAR_EVENT,
 * or runs onShortcut instead where given (narrow screens open the drawer).
 * The sidebar only renders after the session loads, never on the server,
 * so reading storage while rendering can't cause a hydration mismatch.
 */
export function useSidebarLayout(onShortcut?: () => void) {
  const [layout, setLayout] = useState<SidebarLayout>(readSaved);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify(layout));
    } catch {
      // Not remembered, but the sidebar still works.
    }
  }, [layout]);

  const toggle = useCallback(() => {
    setLayout((current) => ({ ...current, collapsed: !current.collapsed }));
  }, []);

  const setWidth = useCallback((width: number) => {
    setLayout((current) => ({ ...current, width: clampSidebarWidth(width) }));
  }, []);

  useEffect(() => {
    const shortcut = onShortcut ?? toggle;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key === "[" &&
        !(event.metaKey || event.ctrlKey || event.altKey) &&
        !isTypingTarget(event.target)
      ) {
        event.preventDefault();
        shortcut();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener(TOGGLE_SIDEBAR_EVENT, shortcut);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener(TOGGLE_SIDEBAR_EVENT, shortcut);
    };
  }, [toggle, onShortcut]);

  return { layout, toggle, setWidth };
}
