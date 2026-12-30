"use client";

import { useState } from "react";

import type { IssueLayout } from "@/lib/issue-layout";
import { parseIssueLayout } from "@/lib/issue-layout";

const TEAM_LAYOUT_KEY = "track0:team-layout:";

function readSaved(teamId: string): IssueLayout {
  try {
    return parseIssueLayout(
      window.localStorage.getItem(`${TEAM_LAYOUT_KEY}${teamId}`)
    );
  } catch {
    // Storage can be off (private windows, blocked cookies).
    return "list";
  }
}

/**
 * Whether you last looked at a team's issues as a list or a board,
 * remembered in this browser. Give the component that uses this the team's
 * id as its key: the choice is read once, when it mounts. Workspace pages
 * only render after the session loads, never on the server, so reading
 * storage while rendering can't cause a hydration mismatch.
 */
export function useTeamLayout(teamId: string) {
  const [layout, setLayout] = useState<IssueLayout>(() => readSaved(teamId));

  const saveLayout = (next: IssueLayout) => {
    setLayout(next);
    try {
      window.localStorage.setItem(`${TEAM_LAYOUT_KEY}${teamId}`, next);
    } catch {
      // Not remembered, but switching still works.
    }
  };

  return { layout, saveLayout };
}
