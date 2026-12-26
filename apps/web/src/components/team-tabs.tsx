"use client";

import { cn } from "@track0/ui/lib/utils";
import Link from "next/link";
import { useTriageCounts } from "@/lib/triage";
import type { Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

const TABS = [
  { key: "issues", label: "Issues", path: "" },
  { key: "triage", label: "Triage", path: "/triage" },
  { key: "cycles", label: "Cycles", path: "/cycles" },
  { key: "workflow", label: "Workflow", path: "/workflow" },
  { key: "members", label: "Members", path: "/members" },
] as const;

export type TeamTab = (typeof TABS)[number]["key"];

/** The team's name with links to its pages, for the page header. */
export function TeamTabs({ team, active }: { team: Team; active: TeamTab }) {
  const { workspace } = useWorkspace();
  const base = `/${workspace.slug}/team/${team.key}`;
  const counts = useTriageCounts();
  const waiting = counts.data?.[team.id] ?? 0;
  // The triage tab shows while the team uses triage, or while you're on it.
  const tabs = TABS.filter(
    (tab) => tab.key !== "triage" || team.triageEnabled || active === "triage"
  );
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <span className="truncate font-medium">{team.name}</span>
      <nav
        aria-label={`${team.name} pages`}
        className="bg-muted flex max-w-full [scrollbar-width:none] gap-0.5 overflow-x-auto rounded-lg p-0.5"
      >
        {tabs.map((tab) => (
          <Link
            aria-current={tab.key === active ? "page" : undefined}
            className={cn(
              "text-muted-foreground hover:text-foreground inline-flex h-6 shrink-0 items-center rounded-md px-2.5 text-xs font-medium transition-colors",
              tab.key === active &&
                "bg-background text-foreground ring-border/60 shadow-xs ring-1"
            )}
            href={{ pathname: `${base}${tab.path}` }}
            key={tab.key}
          >
            {tab.label}
            {tab.key === "triage" && waiting > 0 ? (
              <span className="bg-brand ml-1.5 inline-flex min-w-4 justify-center rounded-full px-1 text-[10px] text-white tabular-nums">
                {waiting}
              </span>
            ) : null}
          </Link>
        ))}
      </nav>
    </span>
  );
}
