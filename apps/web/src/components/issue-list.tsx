"use client";

import { Button } from "@track0/ui/components/button";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { useCreateIssue } from "@/components/create-issue-dialog";
import { IssueRow } from "@/components/issue-row";
import { CATEGORY_COLORS, StateIcon } from "@/lib/issue-meta";
import { groupByState } from "@/lib/issue-order";
import type { Issue, WorkflowState } from "@/lib/types";

/** Short sections render every row; longer ones only the rows in view. */
const VIRTUAL_FROM = 60;
/** Rows kept above and below the window, so a fast scroll doesn't show gaps. */
const OVERSCAN = 12;
/** IssueRow is h-10. Measured from a rendered row once there is one. */
const DEFAULT_ROW_HEIGHT = 40;
/** Rows drawn before the first measurement, enough to fill a tall window. */
const FIRST_PAINT = 40;

interface Range {
  end: number;
  rowHeight: number;
  start: number;
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  let node = element.parentElement;
  while (node) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * The rows of a section that are in (or near) the scroll container's
 * window. Recomputed on scroll and whenever the list or window resizes,
 * such as when a section above collapses.
 */
function useVisibleRange(
  ref: React.RefObject<HTMLDivElement | null>,
  count: number
): Range {
  const [range, setRange] = useState<Range>({
    start: 0,
    end: Math.min(count, FIRST_PAINT),
    rowHeight: DEFAULT_ROW_HEIGHT,
  });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const scroller = scrollParent(element);
    let frame = 0;
    const update = () => {
      frame = 0;
      const row = element.firstElementChild?.getBoundingClientRect().height;
      const rowHeight = row && row > 0 ? row : DEFAULT_ROW_HEIGHT;
      const viewTop = scroller ? scroller.getBoundingClientRect().top : 0;
      const viewHeight = scroller ? scroller.clientHeight : window.innerHeight;
      // How far the window's top edge sits below this section's first row.
      const offset = viewTop - element.getBoundingClientRect().top;
      const start = Math.min(
        count,
        Math.max(0, Math.floor(offset / rowHeight) - OVERSCAN)
      );
      const end = Math.max(
        start,
        Math.min(count, Math.ceil((offset + viewHeight) / rowHeight) + OVERSCAN)
      );
      setRange((current) =>
        current.start === start &&
        current.end === end &&
        current.rowHeight === rowHeight
          ? current
          : { start, end, rowHeight }
      );
    };
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(update);
      }
    };
    update();
    const target: HTMLElement | Window = scroller ?? window;
    target.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    if (scroller) {
      observer.observe(scroller);
    }
    const list = element.closest("[data-issue-list]");
    if (list) {
      observer.observe(list);
    }
    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
    };
  }, [ref, count]);

  return range;
}

/**
 * A long section's rows, drawn only where they can be seen. Padding stands
 * in for the rows above and below, so the scrollbar, sticky headers and
 * scroll position behave as if every row were there.
 */
function VirtualRows({ issues }: { issues: Issue[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const { start, end, rowHeight } = useVisibleRange(ref, issues.length);
  return (
    <div
      ref={ref}
      style={{
        paddingTop: start * rowHeight,
        paddingBottom: (issues.length - end) * rowHeight,
      }}
    >
      {issues.slice(start, end).map((issue) => (
        <IssueRow issue={issue} key={issue.id} />
      ))}
    </div>
  );
}

function Rows({ issues }: { issues: Issue[] }) {
  if (issues.length >= VIRTUAL_FROM) {
    return <VirtualRows issues={issues} />;
  }
  return issues.map((issue) => <IssueRow issue={issue} key={issue.id} />);
}

interface Group {
  icon: React.ReactNode;
  issues: Issue[];
  key: string;
  /** Set for a team's own state, so "+" can create issues in it. */
  state?: WorkflowState;
  title: string;
}

function GroupSection({ group }: { group: Group }) {
  const [collapsed, setCollapsed] = useState(false);
  const { open } = useCreateIssue();
  return (
    <section>
      <div className="bg-muted/60 sticky top-[var(--page-header-height,3.5rem)] z-[15] flex h-9 items-center gap-2 border-b px-4 text-[13px] backdrop-blur-sm md:px-6">
        <button
          aria-expanded={!collapsed}
          className="flex items-center gap-2"
          onClick={() => setCollapsed(!collapsed)}
          type="button"
        >
          <ChevronDownIcon
            className={`size-3.5 transition-transform ${collapsed ? "-rotate-90" : ""}`}
          />
          {group.icon}
          <span className="font-medium">{group.title}</span>
          <span className="text-muted-foreground tabular-nums">
            {group.issues.length}
          </span>
        </button>
        {group.state ? (
          <Button
            aria-label={`New issue in ${group.title}`}
            className="ml-auto"
            onClick={() =>
              open({ teamId: group.state?.teamId, stateId: group.state?.id })
            }
            size="icon-xs"
            variant="ghost"
          >
            <PlusIcon />
          </Button>
        ) : null}
      </div>
      {collapsed ? null : <Rows issues={group.issues} />}
    </section>
  );
}

/** A team's issues, one section per workflow state (empty ones hidden). */
export function TeamIssueList({
  issues,
  states,
  sorted = false,
}: {
  issues: Issue[];
  states: WorkflowState[];
  /** The query sorts them (sort:), so keep the server's order. */
  sorted?: boolean;
}) {
  const grouped = groupByState(issues, sorted);
  const groups: Group[] = states
    .map((state) => ({
      key: state.id,
      title: state.name,
      icon: <StateIcon category={state.category} color={state.color} />,
      issues: grouped.get(state.id) ?? [],
      state,
    }))
    .filter((group) => group.issues.length > 0);

  return <GroupedList groups={groups} />;
}

const CATEGORY_ORDER: { category: WorkflowState["category"]; title: string }[] =
  [
    { category: "started", title: "In progress" },
    { category: "unstarted", title: "Todo" },
    { category: "backlog", title: "Backlog" },
    { category: "completed", title: "Done" },
    { category: "canceled", title: "Canceled" },
  ];

/** Issues from any team, grouped by state category (My issues). */
export function CategoryIssueList({ issues }: { issues: Issue[] }) {
  const groups: Group[] = CATEGORY_ORDER.map(({ category, title }) => ({
    key: category,
    title,
    icon: <StateIcon category={category} color={CATEGORY_COLORS[category]} />,
    issues: issues.filter((issue) => issue.stateCategory === category),
  })).filter((group) => group.issues.length > 0);

  return <GroupedList groups={groups} />;
}

function GroupedList({ groups }: { groups: Group[] }) {
  if (groups.length === 0) {
    return (
      <p className="text-muted-foreground p-8 text-center text-sm">
        No issues here. Press <kbd className="font-mono">C</kbd> to create one.
      </p>
    );
  }
  return (
    <div data-issue-list>
      {groups.map((group) => (
        <GroupSection group={group} key={group.key} />
      ))}
    </div>
  );
}
