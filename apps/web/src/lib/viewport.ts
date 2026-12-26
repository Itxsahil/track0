"use client";

import { useCallback, useSyncExternalStore } from "react";

/** Opens the sidebar drawer on narrow screens (the page header's menu button sends it). */
export const OPEN_NAV_EVENT = "track0:open-nav";

/** Tailwind's md and lg breakpoints, in the same units. */
export const VIEWPORT = {
  tablet: "(min-width: 48rem)",
  desktop: "(min-width: 64rem)",
} as const;

/**
 * Whether the window matches a media query, updated as it resizes.
 * The workspace pages render only in the browser, after the session
 * loads, so the server value is never shown; it assumes a wide screen.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    [query]
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => true
  );
}

export function openNav() {
  document.dispatchEvent(new CustomEvent(OPEN_NAV_EVENT));
}
