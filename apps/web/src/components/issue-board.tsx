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
  PointerSensor,
  pointerWithin,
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
import { useState } from "react";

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
      className={cn("outline-none", isDragging && "opacity-30")}
    >
      <IssueCard issue={issue} />
    </div>
  );
}

function Column({ state, issues }: { state: WorkflowState; issues: Issue[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: state.id });
  const { open } = useCreateIssue();
  return (
    <section className="bg-muted/50 ring-border/60 flex max-h-full min-h-0 w-72 shrink-0 flex-col rounded-xl ring-1">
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
      <SortableContext
        items={issues.map((issue) => issue.id)}
        strategy={verticalListSortingStrategy}
      >
        <div
          className={cn(
            "flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain rounded-b-xl p-2 pt-0 transition-colors",
            isOver && "bg-muted"
          )}
          ref={setNodeRef}
        >
          {issues.map((issue) => (
            <SortableCard issue={issue} key={issue.id} />
          ))}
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

/** Where the dropped card ends up in its column, as its two neighbours. */
function neighboursAfterDrop(
  column: string[],
  issueId: string,
  overId: string
) {
  let ids = column;
  const fromIndex = ids.indexOf(issueId);
  const overIndex = ids.indexOf(overId);
  if (overIndex !== -1 && overIndex !== fromIndex) {
    ids = arrayMove(ids, fromIndex, overIndex);
  }
  const index = ids.indexOf(issueId);
  return { previousId: ids[index - 1] ?? null, nextId: ids[index + 1] ?? null };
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
  const [activeId, setActiveId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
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
  // While dragging, show the order being built; otherwise the cache's.
  const columns = dragColumns ?? serverColumns;

  function onDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
    setDragColumns(serverColumns);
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
    const { previousId, nextId } = neighboursAfterDrop(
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
      <div className="flex h-full gap-3 overflow-x-auto p-4 md:p-6">
        {states.map((state) => (
          <Column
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
