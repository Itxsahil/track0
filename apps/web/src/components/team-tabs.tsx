"use client";

import { cn } from "@track0/ui/lib/utils";
import Link from "next/link";

import type { Team } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

const TABS = [
  { key: "issues", label: "Issues", path: "" },
  { key: "cycles", label: "Cycles", path: "/cycles" },
  { key: "workflow", label: "Workflow", path: "/workflow" },
  { key: "members", label: "Members", path: "/members" },
] as const;

export type TeamTab = (typeof TABS)[number]["key"];

/** The team's name with links to its pages, for the page header. */
export function TeamTabs({ team, active }: { team: Team; active: TeamTab }) {
  const { workspace } = useWorkspace();
  const base = `/${workspace.slug}/team/${team.key}`;
  return (
    <span className="flex items-center gap-3">
      <span>{team.name}</span>
      <nav aria-label={`${team.name} pages`} className="flex gap-1">
        {TABS.map((tab) => (
          <Link
            aria-current={tab.key === active ? "page" : undefined}
            className={cn(
              "text-muted-foreground hover:text-foreground px-1.5 py-0.5 text-xs font-normal",
              tab.key === active && "bg-muted text-foreground"
            )}
            href={{ pathname: `${base}${tab.path}` }}
            key={tab.key}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
    </span>
  );
}
