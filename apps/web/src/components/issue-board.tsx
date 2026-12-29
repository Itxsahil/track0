"use client";

import type {
  CollisionDetection,
  DragEndEvent,
  DragOverEvent,
  DragStartEvent,
} from "@dnd-kit/core";
import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@track0/ui/components/button";
import { cn } from "@track0/ui/lib/utils";
import { generateKeyBetween } from "fractional-indexing";
import { PlusIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useCreateIssue } from "@/components/create-issue-dialog";
import {
  AssigneePicker,
  LabelChips,
  PriorityPicker,
} from "@/components/issue-pickers";
import { IssueLink, SubIssueProgress } from "@/components/issue-row";
import { SlaBadge } from "@/components/sla-badge";
import { StateIcon } from "@/lib/issue-meta";
import { useMoveIssue, useUpdateIssue } from "@/lib/issue-mutations";
import { groupByState } from "@/lib/issue-order";
import type { Issue, WorkflowState } from "@/lib/types";

type Columns = Record<string, string[]>;

/** Columns with fewer cards draw them all; longer ones only those in view. */
const VIRTUAL_CARDS_FROM = 40;
/** Cards are drawn this far (px) above and below the column's window. */
const CARD_OVERSCAN = 600;
/** A card's height before it has been drawn and measured. */
const ESTIMATED_CARD_HEIGHT = 96;
/** The gap-2 between cards. */
const CARD_GAP = 8;
/** The column height assumed before the first measurement. */
const DEFAULT_VIEW_HEIGHT = 1000;

interface CardWindow {
  end: number;
  paddingBottom: number;
  paddingTop: number;
  start: number;
}

/** Which cards overlap the window, from measured (or estimated) heights. */
function cardWindow(
  ids: string[],
  heights: Map<string, number>,
  view: { top: number; height: number },
  keep: number
): CardWindow {
  const offsets: number[] = [];
  let offset = 0;
  for (const id of ids) {
    offsets.push(offset);
    offset += (heights.get(id) ?? ESTIMATED_CARD_HEIGHT) + CARD_GAP;
  }
  const from = view.top - CARD_OVERSCAN;
  const to = view.top + view.height + CARD_OVERSCAN;
  let start = offsets.findIndex(
    (top, index) =>
      top + (heights.get(ids[index] ?? "") ?? ESTIMATED_CARD_HEIGHT) >= from
  );
  if (start === -1) {
    start = ids.length;
  }
  let end = offsets.findIndex((top) => top > to);
  if (end === -1) {
    end = ids.length;
  }
  // The card being dragged stays drawn, wherever the column scrolls.
  if (keep !== -1) {
    start = Math.min(start, keep);
    end = Math.max(end, keep + 1);
  }
  end = Math.max(start, end);
  return {
    start,
    end,
    paddingTop: offsets[start] ?? offset,
    paddingBottom: offset - (offsets[end] ?? offset),
  };
}

/**
 * Tracks a column's scroll window and its cards' heights. Cards report
 * their size through `measure`; the window moves on scroll and resize.
 */
function useCardWindow(
  scroller: React.RefObject<HTMLDivElement | null>,
  content: React.RefObject<HTMLDivElement | null>,
  enabled: boolean
) {
  const heights = useRef(new Map<string, number>());
  const observer = useRef<ResizeObserver | null>(null);
  const [view, setView] = useState({ top: 0, height: DEFAULT_VIEW_HEIGHT });
  const [, setMeasured] = useState(0);

  useLayoutEffect(() => {
    const box = scroller.current;
    const inner = content.current;
    if (!(enabled && box && inner)) {
      return;
    }
    let frame = 0;
    const update = () => {
      frame = 0;
      const top =
        box.getBoundingClientRect().top - inner.getBoundingClientRect().top;
      const height = box.clientHeight;
      setView((current) =>
        current.top === top && current.height === height
          ? current
          : { top, height }
      );
    };
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(update);
      }
    };
    update();
    box.addEventListener("scroll", schedule, { passive: true });
    let changed = 0;
    const resize = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const id = entry.target.getAttribute("data-card-id");
        const height = entry.borderBoxSize[0]?.blockSize;
        if (id && height && heights.current.get(id) !== height) {
          heights.current.set(id, height);
          changed += 1;
        }
      }
      if (changed > 0) {
        changed = 0;
        setMeasured((count) => count + 1);
      }
      schedule();
    });
    resize.observe(box);
    for (const card of inner.querySelectorAll("[data-card-id]")) {
      resize.observe(card);
    }
    observer.current = resize;
    return () => {
      cancelAnimationFrame(frame);
      box.removeEventListener("scroll", schedule);
      resize.disconnect();
      observer.current = null;
    };
  }, [scroller, content, enabled]);

  // Stable, so React attaches it once per card rather than every render.
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      return;
    }
    observer.current?.observe(node);
    return () => observer.current?.unobserve(node);
  }, []);

  return { heights: heights.current, view, measure };
}

function IssueCard({
  issue,
  overlay = false,
}: {
  issue: Issue;
  overlay?: boolean;
}) {
  const update = useUpdateIssue();
  return (
    <div
      className={cn(
        "bg-card ring-border hover:ring-foreground/20 relative grid gap-2 rounded-lg p-3 text-sm shadow-xs ring-1 transition-shadow hover:shadow-sm",
        overlay && "rotate-1 shadow-lg"
      )}
    >
      <div className="text-muted-foreground text-xs font-medium tabular-nums">
        {issue.identifier}
      </div>
      <IssueLink
        className="line-clamp-2 font-medium whitespace-normal"
        issue={issue}
      />
      <div className="relative z-10 flex flex-wrap items-center gap-1">
        <PriorityPicker
          onChange={(priority) =>
            update.mutate({ input: { issueId: issue.id, priority } })
          }
          priority={issue.priority}
        />
        <SubIssueProgress issue={issue} />
        <SlaBadge issue={issue} />
        <LabelChips labelIds={issue.labelIds} />
        <span className="ml-auto">
          <AssigneePicker
            assigneeId={issue.assigneeId}
            onChange={(assigneeId) =>
              update.mutate({ input: { issueId: issue.id, assigneeId } })
            }
          />
        </span>
      </div>
    </div>
  );
}

function SortableCard({ issue }: { issue: Issue }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: issue.id,
    // dnd-kit defaults to role="button", but a button's children are
    // presentational in ARIA, so screen readers could lose the issue link.
    attributes: { role: "group", roleDescription: "draggable issue" },
  });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      // The press and hold drags the card instead of opening the
      // browser's link preview.
      className={cn(
        "outline-none [-webkit-touch-callout:none]",
        isDragging && "opacity-30"
      )}
    >
      <IssueCard issue={issue} />
    </div>
  );
}

function Column({
  state,
  issues,
  activeId,
}: {
  state: WorkflowState;
  issues: Issue[];
  activeId: string | null;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: state.id });
  const { open } = useCreateIssue();
  const scroller = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const virtual = issues.length >= VIRTUAL_CARDS_FROM;
  const { heights, view, measure } = useCardWindow(scroller, content, virtual);
  const ids = issues.map((issue) => issue.id);
  const shown = virtual
    ? cardWindow(ids, heights, view, activeId ? ids.indexOf(activeId) : -1)
    : { start: 0, end: issues.length, paddingTop: 0, paddingBottom: 0 };
  return (
    <section className="bg-muted/50 ring-border/60 flex max-h-full min-h-0 w-[min(18rem,calc(100vw-3rem))] shrink-0 snap-start flex-col rounded-xl ring-1">
      <header className="flex h-10 items-center gap-2 px-3 text-[13px]">
        <StateIcon category={state.category} color={state.color} />
        <span className="font-medium">{state.name}</span>
        <span className="text-muted-foreground tabular-nums">
          {issues.length}
        </span>
        <Button
          aria-label={`New issue in ${state.name}`}
          className="ml-auto"
          onClick={() => open({ teamId: state.teamId, stateId: state.id })}
          size="icon-xs"
          variant="ghost"
        >
          <PlusIcon />
        </Button>
      </header>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div
          className={cn(
            "min-h-24 flex-1 overflow-y-auto overscroll-y-contain rounded-b-xl p-2 pt-1 transition-colors",
            isOver && "bg-muted"
          )}
          ref={(node) => {
            scroller.current = node;
            setNodeRef(node);
          }}
        >
          {/* Long columns draw only the cards near the window; padding
              stands in for the rest, so the scrollbar stays true. */}
          <div
            className="flex flex-col gap-2"
            ref={content}
            style={{
              paddingTop: shown.paddingTop,
              paddingBottom: shown.paddingBottom,
            }}
          >
            {issues.slice(shown.start, shown.end).map((issue) => (
              <div data-card-id={issue.id} key={issue.id} ref={measure}>
                <SortableCard issue={issue} />
              </div>
            ))}
          </div>
        </div>
      </SortableContext>
    </section>
  );
}

/**
 * Prefer whatever is under the pointer. closestCorners alone compares all
 * four corners, so a tall, empty column loses to the dragged card's own
 * placeholder in the column it just left.
 */
const collisionDetection: CollisionDetection = (args) => {
  const underPointer = pointerWithin(args);
  return underPointer.length > 0 ? underPointer : closestCorners(args);
};

/** The column (state id) holding a card, or the column itself if id is one. */
function columnOf(id: string, columns: Columns): string | undefined {
  if (id in columns) {
    return id;
  }
  return Object.keys(columns).find((stateId) => columns[stateId]?.includes(id));
}

/**
 * Moves a card into the column under the pointer, before the card it's
 * over (or at the end). Returns the same object if nothing changes.
 */
function moveAcrossColumns(
  columns: Columns,
  cardId: string,
  overId: string
): Columns {
  const fromColumn = columnOf(cardId, columns);
  const toColumn = columnOf(overId, columns);
  if (!(fromColumn && toColumn) || fromColumn === toColumn) {
    return columns;
  }
  const source = (columns[fromColumn] ?? []).filter((id) => id !== cardId);
  const target = [...(columns[toColumn] ?? [])];
  const overIndex = target.indexOf(overId);
  target.splice(overIndex === -1 ? target.length : overIndex, 0, cardId);
  return { ...columns, [fromColumn]: source, [toColumn]: target };
}

/** A dropped card whose move hasn't reached the issues yet. */
interface Landing {
  /** The board as it was dropped. */
  columns: Columns;
  issueId: string;
  /** Where the card was before, to notice when the move arrives. */
  sortOrder: string;
  stateId: string;
}

/** How long (ms) a drop waits for its move before showing the issues again. */
const LANDING_TIMEOUT = 2000;

/** The column's order once the card is dropped, and the card's neighbours. */
function columnAfterDrop(column: string[], issueId: string, overId: string) {
  let ids = column;
  const fromIndex = ids.indexOf(issueId);
  const overIndex = ids.indexOf(overId);
  if (overIndex !== -1 && overIndex !== fromIndex) {
    ids = arrayMove(ids, fromIndex, overIndex);
  }
  const index = ids.indexOf(issueId);
  return {
    ids,
    previousId: ids[index - 1] ?? null,
    nextId: ids[index + 1] ?? null,
  };
}

/** True when a drop leaves the card exactly where it was. */
function sameNeighbours(
  column: string[],
  issueId: string,
  previousId: string | null,
  nextId: string | null
) {
  const index = column.indexOf(issueId);
  return (
    column[index - 1] === (previousId ?? undefined) &&
    column[index + 1] === (nextId ?? undefined)
  );
}

/** Same key math as the server, so the card stays put until it answers. */
function sortKeyBetween(previous?: Issue, next?: Issue) {
  const before = previous?.sortOrder ?? null;
  const after = next?.sortOrder ?? null;
  if (before !== null && after !== null && before >= after) {
    return generateKeyBetween(before, null);
  }
  return generateKeyBetween(before, after);
}

export function IssueBoard({
  issues,
  states,
  sorted = false,
}: {
  issues: Issue[];
  states: WorkflowState[];
  /** The query sorts them (sort:), so columns keep the server's order. */
  sorted?: boolean;
}) {
  const move = useMoveIssue();
  const [dragColumns, setDragColumns] = useState<Columns | null>(null);
  const [landing, setLanding] = useState<Landing | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // On a touch screen a swipe scrolls the board; a card only picks up
    // after a short press and hold, so a swipe can't move an issue.
    useSensor(TouchSensor, {
      activationConstraint: { delay: 250, tolerance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const issueById = new Map(issues.map((issue) => [issue.id, issue]));
  const grouped = groupByState(issues, sorted);
  const serverColumns: Columns = Object.fromEntries(
    states.map((state) => [
      state.id,
      (grouped.get(state.id) ?? []).map((issue) => issue.id),
    ])
  );

  // The move reaches the issues a moment after the drop. Until then keep the
  // board as it was dropped, or the card would jump back to its old column.
  const landed = landing ? issueById.get(landing.issueId) : undefined;
  if (
    landing &&
    (landed?.stateId !== landing.stateId ||
      landed.sortOrder !== landing.sortOrder)
  ) {
    setLanding(null);
  }
  useEffect(() => {
    if (!landing) {
      return;
    }
    const timer = setTimeout(() => setLanding(null), LANDING_TIMEOUT);
    return () => clearTimeout(timer);
  }, [landing]);

  // While dragging, show the order being built; otherwise the cache's.
  const columns = dragColumns ?? landing?.columns ?? serverColumns;

  function onDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
    setDragColumns(columns);
    setLanding(null);
  }

  // Moving across columns happens live, so the card shows where it'll land.
  function onDragOver({ active: dragged, over }: DragOverEvent) {
    if (!over) {
      return;
    }
    setDragColumns((current) =>
      moveAcrossColumns(
        current ?? serverColumns,
        String(dragged.id),
        String(over.id)
      )
    );
  }

  function onDragEnd({ active: dragged, over }: DragEndEvent) {
    setActiveId(null);
    setDragColumns(null);
    if (!over) {
      return;
    }
    // The last onDragOver update may not have rendered yet if the card was
    // dropped quickly, so settle the column from where it was dropped.
    const current = moveAcrossColumns(
      dragColumns ?? serverColumns,
      String(dragged.id),
      String(over.id)
    );
    const issue = issueById.get(String(dragged.id));
    const column = columnOf(String(dragged.id), current);
    if (!(issue && column)) {
      return;
    }
    const { ids, previousId, nextId } = columnAfterDrop(
      current[column] ?? [],
      issue.id,
      String(over.id)
    );
    if (
      column === issue.stateId &&
      sameNeighbours(serverColumns[column] ?? [], issue.id, previousId, nextId)
    ) {
      return;
    }
    setLanding({
      columns: { ...current, [column]: ids },
      issueId: issue.id,
      sortOrder: issue.sortOrder,
      stateId: issue.stateId,
    });
    const state = states.find((entry) => entry.id === column);
    move.mutate({
      input: { issueId: issue.id, stateId: column, previousId, nextId },
      optimistic: {
        sortOrder: sortKeyBetween(
          previousId ? issueById.get(previousId) : undefined,
          nextId ? issueById.get(nextId) : undefined
        ),
        stateId: column,
        ...(state && { stateName: state.name, stateCategory: state.category }),
      },
    });
  }

  const draggedIssue = activeId ? issueById.get(activeId) : undefined;

  return (
    <DndContext
      collisionDetection={collisionDetection}
      onDragCancel={() => {
        setActiveId(null);
        setDragColumns(null);
      }}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragStart={onDragStart}
      sensors={sensors}
    >
      {/* On a phone the lanes snap into place as you swipe across them. */}
      <div
        className={cn(
          "flex h-full scroll-px-4 gap-3 overflow-x-auto p-4 md:snap-none md:p-6",
          // Snapping would turn each step of the drag's auto-scroll into a
          // whole column, so a card couldn't stop at the next one.
          activeId ? "snap-none" : "snap-x snap-mandatory"
        )}
      >
        {states.map((state) => (
          <Column
            activeId={activeId}
            issues={(columns[state.id] ?? []).flatMap((id) => {
              const issue = issueById.get(id);
              return issue ? [issue] : [];
            })}
            key={state.id}
            state={state}
          />
        ))}
      </div>
      <DragOverlay>
        {draggedIssue ? <IssueCard issue={draggedIssue} overlay /> : null}
      </DragOverlay>
    </DndContext>
  );
}
