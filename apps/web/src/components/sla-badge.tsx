"use client";

import { cn } from "@track0/ui/lib/utils";
import {
  AlarmClockIcon,
  CircleCheckIcon,
  CircleXIcon,
  OctagonAlertIcon,
  TimerIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { shortDuration, slaStatusOf } from "@/lib/sla";
import type { Issue } from "@/lib/types";

const DATE_TIME = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** The time, re-rendered every minute so countdowns stay current. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

type SlaIssue = Pick<
  Issue,
  "canceledAt" | "completedAt" | "slaDueAt" | "slaStartedAt"
>;

/**
 * An issue's SLA, with an icon and words so it never relies on color:
 * time left, close (amber), over (red), and on the issue page whether it
 * was met. Shows nothing for issues without a deadline.
 */
export function SlaBadge({
  issue,
  showFinished = false,
}: {
  issue: SlaIssue;
  showFinished?: boolean;
}) {
  const now = useNow();
  const status = slaStatusOf(issue, now);
  if (
    status === "none" ||
    !issue.slaDueAt ||
    ((status === "met" || status === "missed") && !showFinished)
  ) {
    return null;
  }
  const due = new Date(issue.slaDueAt);
  const left = due.getTime() - now;
  const views = {
    on_track: {
      icon: TimerIcon,
      text: `SLA ${shortDuration(left)}`,
      tone: "text-muted-foreground ring-border",
      title: "On track",
    },
    at_risk: {
      icon: AlarmClockIcon,
      text: `SLA ${shortDuration(left)}`,
      tone: "text-[var(--sla-warn)] ring-[var(--sla-warn)]/40",
      title: "Close to its deadline",
    },
    breached: {
      icon: OctagonAlertIcon,
      text: `SLA ${shortDuration(left)} over`,
      tone: "text-[var(--sla-bad)] ring-[var(--sla-bad)]/40",
      title: "Past its deadline",
    },
    met: {
      icon: CircleCheckIcon,
      text: "SLA met",
      tone: "text-[var(--sla-good)] ring-[var(--sla-good)]/40",
      title: "Finished in time",
    },
    missed: {
      icon: CircleXIcon,
      text: "SLA missed",
      tone: "text-[var(--sla-bad)] ring-[var(--sla-bad)]/40",
      title: "Finished after its deadline",
    },
  } as const;
  const view = views[status];
  const Icon = view.icon;
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 px-1.5 text-[11px] tabular-nums ring-1",
        view.tone
      )}
      title={`${view.title} · due ${DATE_TIME.format(due)}`}
    >
      <Icon aria-hidden="true" className="size-3" />
      {view.text}
    </span>
  );
}
