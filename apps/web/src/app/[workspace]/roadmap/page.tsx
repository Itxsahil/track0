"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Checkbox } from "@track0/ui/components/checkbox";
import { Label } from "@track0/ui/components/label";
import { cn } from "@track0/ui/lib/utils";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { KeyboardEvent, PointerEvent } from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { Avatar } from "@/lib/issue-meta";
import {
  PROJECT_STATUSES,
  ProjectStatusIcon,
  projectStatusLabel,
} from "@/lib/projects";
import type { Zoom } from "@/lib/roadmap";
import {
  fromDay,
  longDay,
  monthLabel,
  monthsBetween,
  monthYearLabel,
  PX_PER_DAY,
  quarterLabel,
  shortDay,
  spanLabel,
  toDay,
  today,
  weekStart,
} from "@/lib/roadmap";
import type { Outputs } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { client, orpc } from "@/utils/orpc";

type Timeline = Outputs["projects"]["timeline"];
type Project = Timeline["projects"][number];
type Milestone = Timeline["milestones"][number];
type ProjectStatus = Project["status"];

/** A project's days on the roadmap, first and last included. */
interface Span {
  end: number;
  start: number;
}

/**
 * The frozen project column's width: a CSS variable set on the timeline,
 * narrower on a phone so the bars still have room.
 */
const LEFT = "var(--roadmap-left)";
const ROW = 40;
const BAR = 20;
const HEADER = 48;
const EDGE = 8;
const NEW_SPAN_DAYS = 28;

/** Work in flight first; finished work only when asked for. */
const ORDER: ProjectStatus[] = [
  "started",
  "planned",
  "paused",
  "backlog",
  "completed",
  "canceled",
];
const FINISHED = new Set<ProjectStatus>(["completed", "canceled"]);

function spanOf(project: Project): Span | null {
  const start = project.startDate ? toDay(project.startDate) : null;
  const end = project.targetDate ? toDay(project.targetDate) : null;
  if (start === null && end === null) {
    return null;
  }
  return { start: start ?? end ?? 0, end: end ?? start ?? 0 };
}

const percent = (done: number, total: number) =>
  total === 0 ? 0 : Math.round((done / total) * 100);

interface Hover {
  lines: string[];
  title: string;
  x: number;
  y: number;
}

/** The roadmap's visible days: a little before today and the earliest
 * project, through a few months after the latest. */
function rangeFor(spans: Span[]) {
  const now = today();
  const first = Math.min(now - 30, ...spans.map((span) => span.start - 14));
  const last = Math.max(now + 150, ...spans.map((span) => span.end + 45));
  const months = monthsBetween(first, last + 31);
  const start = months[0] ?? first;
  const end = months.at(-1) ?? last;
  return { start, days: end - start };
}

function Scale({
  range,
  ppd,
  zoom,
}: {
  ppd: number;
  range: { days: number; start: number };
  zoom: Zoom;
}) {
  const months = monthsBetween(range.start, range.start + range.days);
  const x = (day: number) => (day - range.start) * ppd;
  const weeks: number[] = [];
  if (zoom === "weeks") {
    for (
      let day = weekStart(range.start) + 7;
      day < range.start + range.days;
      day += 7
    ) {
      weeks.push(day);
    }
  }
  const top = months.filter(
    (day) =>
      zoom !== "quarters" || new Date(day * 86_400_000).getUTCMonth() % 3 === 0
  );
  return (
    <div
      className="text-muted-foreground relative h-full text-[11px]"
      style={{ width: range.days * ppd }}
    >
      {top.map((day, index) => (
        // A block as wide as the month (or quarter), with its label stuck
        // just right of the frozen project column while the block is on
        // screen, so the current month stays named after scrolling.
        <div
          className="absolute top-0 h-full border-l"
          key={day}
          style={{
            left: x(day),
            width: x(top[index + 1] ?? range.start + range.days) - x(day),
          }}
        >
          <span
            className="sticky top-1.5 mt-1.5 inline-block pl-1.5 font-medium whitespace-nowrap"
            style={{ left: LEFT }}
          >
            {zoom === "quarters" ? quarterLabel(day) : monthYearLabel(day)}
          </span>
        </div>
      ))}
      {zoom === "weeks"
        ? weeks.map((day) => (
            <span
              className="absolute bottom-1.5 pl-1 whitespace-nowrap tabular-nums"
              key={day}
              style={{ left: x(day) }}
            >
              {shortDay(day)}
            </span>
          ))
        : months.map((day) => (
            <span
              className="absolute bottom-1.5 pl-1.5 whitespace-nowrap"
              key={day}
              style={{ left: x(day) }}
            >
              {zoom === "quarters" ? monthLabel(day).slice(0, 1) : ""}
            </span>
          ))}
    </div>
  );
}

/** Month lines, week lines and today, behind and over the rows. */
function Grid({
  range,
  ppd,
  zoom,
  height,
}: {
  height: number;
  ppd: number;
  range: { days: number; start: number };
  zoom: Zoom;
}) {
  const x = (day: number) => (day - range.start) * ppd;
  const now = today();
  const lines =
    zoom === "weeks"
      ? Array.from(
          { length: Math.ceil(range.days / 7) },
          (_, index) => weekStart(range.start) + 7 * (index + 1)
        )
      : monthsBetween(range.start, range.start + range.days);
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute top-0"
      style={{ left: LEFT, height, width: range.days * ppd }}
    >
      {lines.map((day) => (
        <span
          className="absolute top-0 h-full w-px"
          key={day}
          style={{ left: x(day), background: "var(--chart-grid)" }}
        />
      ))}
      <span
        className="absolute top-0 h-full"
        style={{
          left: x(now) + ppd / 2,
          borderLeft: "1.5px dashed var(--muted-foreground)",
        }}
      />
    </div>
  );
}

interface BarProps {
  onCommit: (span: Span) => void;
  onHover: (hover: Hover | null) => void;
  onOpen: () => void;
  onPreview: (span: Span | null) => void;
  ppd: number;
  project: Project;
  rangeStart: number;
  span: Span;
}

type DragMode = "move" | "start" | "end";

/**
 * A project's bar: drag it to move, drag an end to change that date,
 * click to open. Arrow keys move it a day; Shift changes the target date
 * and Alt the start date.
 */
function Bar({
  project,
  span,
  ppd,
  rangeStart,
  onCommit,
  onPreview,
  onOpen,
  onHover,
}: BarProps) {
  const drag = useRef<{
    mode: DragMode;
    moved: boolean;
    origin: Span;
    x: number;
  } | null>(null);
  const [cursor, setCursor] = useState("grab");
  const left = (span.start - rangeStart) * ppd;
  const width = Math.max(ppd, (span.end - span.start + 1) * ppd);
  const done = percent(project.completedCount, project.issueCount);
  const days = span.end - span.start + 1;

  const modeAt = (event: PointerEvent<HTMLButtonElement>): DragMode => {
    const offset =
      event.clientX - event.currentTarget.getBoundingClientRect().left;
    if (offset < EDGE) {
      return "start";
    }
    return offset > event.currentTarget.offsetWidth - EDGE ? "end" : "move";
  };
  const shifted = (origin: Span, mode: DragMode, by: number): Span => {
    if (mode === "move") {
      return { start: origin.start + by, end: origin.end + by };
    }
    if (mode === "start") {
      return {
        start: Math.min(origin.start + by, origin.end),
        end: origin.end,
      };
    }
    return {
      start: origin.start,
      end: Math.max(origin.end + by, origin.start),
    };
  };
  const hover = (target: HTMLElement): Hover => {
    const box = target.getBoundingClientRect();
    return {
      title: project.name,
      x: box.left,
      y: box.bottom + 6,
      lines: [
        `${projectStatusLabel(project.status)} · ${done}% done (${project.completedCount} of ${project.issueCount} issues)`,
        `${longDay(span.start)} – ${longDay(span.end)} · ${spanLabel(days)}`,
        project.startDate && project.targetDate
          ? "Drag to move, drag an end to change it"
          : `No ${project.startDate ? "target" : "start"} date yet: drag an end to set it`,
      ],
    };
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (step === undefined) {
      return;
    }
    event.preventDefault();
    let mode: DragMode = "move";
    if (event.shiftKey) {
      mode = "end";
    } else if (event.altKey) {
      mode = "start";
    }
    onCommit(shifted(span, mode, step));
  };

  return (
    <button
      aria-label={`${project.name}: ${longDay(span.start)} to ${longDay(span.end)}, ${done}% done. Arrow keys move it; Shift changes the target date, Alt the start date.`}
      className="focus-visible:ring-ring absolute rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
      onBlur={() => onHover(null)}
      onFocus={(event) => onHover(hover(event.currentTarget))}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          mode: modeAt(event),
          moved: false,
          origin: span,
          x: event.clientX,
        };
        onHover(null);
      }}
      onPointerLeave={() => (drag.current ? null : onHover(null))}
      onPointerMove={(event) => {
        const { current } = drag;
        if (!current) {
          const mode = modeAt(event);
          setCursor(mode === "move" ? "grab" : "ew-resize");
          onHover(hover(event.currentTarget));
          return;
        }
        const dx = event.clientX - current.x;
        if (Math.abs(dx) > 3) {
          current.moved = true;
        }
        onPreview(shifted(current.origin, current.mode, Math.round(dx / ppd)));
      }}
      onPointerUp={(event) => {
        const { current } = drag;
        drag.current = null;
        if (!current) {
          return;
        }
        if (current.moved) {
          onCommit(
            shifted(
              current.origin,
              current.mode,
              Math.round((event.clientX - current.x) / ppd)
            )
          );
        } else {
          onPreview(null);
          onOpen();
        }
      }}
      style={{
        left,
        width,
        top: (ROW - BAR) / 2,
        height: BAR,
        cursor,
        background: "var(--roadmap-bar)",
        touchAction: "none",
      }}
      type="button"
    >
      <span
        className="absolute inset-y-0 left-0 rounded-l-[4px]"
        style={{
          width: `${done}%`,
          background: "var(--roadmap-done)",
          borderTopRightRadius: done === 100 ? 4 : 0,
          borderBottomRightRadius: done === 100 ? 4 : 0,
        }}
      />
    </button>
  );
}

function MilestoneMark({
  milestone,
  ppd,
  rangeStart,
  href,
  onHover,
}: {
  href: string;
  milestone: Milestone;
  onHover: (hover: Hover | null) => void;
  ppd: number;
  rangeStart: number;
}) {
  if (!milestone.targetDate) {
    return null;
  }
  const day = toDay(milestone.targetDate);
  const done =
    milestone.issueCount > 0 &&
    milestone.completedCount === milestone.issueCount;
  const show = (target: HTMLElement) => {
    const box = target.getBoundingClientRect();
    onHover({
      title: `◆ ${milestone.name}`,
      x: box.left,
      y: box.bottom + 6,
      lines: [
        longDay(day),
        `${milestone.completedCount} of ${milestone.issueCount} issues done${done ? " · complete" : ""}`,
      ],
    });
  };
  return (
    <Link
      aria-label={`Milestone ${milestone.name}, ${longDay(day)}, ${milestone.completedCount} of ${milestone.issueCount} done`}
      className="focus-visible:ring-ring absolute z-10 grid size-6 place-items-center rounded-sm outline-none focus-visible:ring-2"
      href={{ pathname: href }}
      onBlur={() => onHover(null)}
      onFocus={(event) => show(event.currentTarget)}
      onPointerEnter={(event) => show(event.currentTarget)}
      onPointerLeave={() => onHover(null)}
      style={{ left: (day - rangeStart + 0.5) * ppd - 12, top: ROW / 2 - 12 }}
    >
      <span
        className="block size-2.5 rotate-45"
        style={{
          background: done ? "var(--foreground)" : "var(--background)",
          border: "2px solid var(--foreground)",
          boxShadow: "0 0 0 2px var(--background)",
        }}
      />
    </Link>
  );
}

function useSchedule() {
  const { workspace } = useWorkspace();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { projectId: string; span: Span }) =>
      client.projects.update({
        workspaceId: workspace.id,
        projectId: input.projectId,
        startDate: fromDay(input.span.start),
        targetDate: fromDay(input.span.end),
      }),
    onError: (error) => toast.error(error.message),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: orpc.projects.key() }),
  });
}

function TableView({ data }: { data: Timeline }) {
  const { workspace } = useWorkspace();
  return (
    <div className="mx-auto max-w-5xl overflow-x-auto p-4 md:p-6">
      <table className="w-full min-w-[36rem] text-sm">
        <thead className="text-muted-foreground text-xs">
          <tr className="border-b">
            <th className="py-2 text-left font-medium" scope="col">
              Project
            </th>
            <th className="py-2 text-left font-medium" scope="col">
              Status
            </th>
            <th className="py-2 text-left font-medium" scope="col">
              Start
            </th>
            <th className="py-2 text-left font-medium" scope="col">
              Target
            </th>
            <th className="py-2 text-right font-medium" scope="col">
              Done
            </th>
            <th className="py-2 pl-6 text-left font-medium" scope="col">
              Milestones
            </th>
          </tr>
        </thead>
        <tbody>
          {data.projects.map((project) => (
            <tr className="border-b align-top" key={project.id}>
              <th className="py-2 text-left font-normal" scope="row">
                <Link
                  className="hover:underline"
                  href={{
                    pathname: `/${workspace.slug}/projects/${project.id}`,
                  }}
                >
                  {project.name}
                </Link>
              </th>
              <td className="py-2">{projectStatusLabel(project.status)}</td>
              <td className="py-2 tabular-nums">
                {project.startDate ? longDay(toDay(project.startDate)) : "–"}
              </td>
              <td className="py-2 tabular-nums">
                {project.targetDate ? longDay(toDay(project.targetDate)) : "–"}
              </td>
              <td className="py-2 text-right tabular-nums">
                {percent(project.completedCount, project.issueCount)}%
              </td>
              <td className="text-muted-foreground py-2 pl-6 text-xs">
                {data.milestones
                  .filter((milestone) => milestone.projectId === project.id)
                  .map((milestone) =>
                    milestone.targetDate
                      ? `${milestone.name} (${shortDay(toDay(milestone.targetDate))})`
                      : milestone.name
                  )
                  .join(", ") || "–"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProjectRow({
  project,
  span,
  milestones,
  range,
  ppd,
  onHover,
  onPreview,
}: {
  milestones: Milestone[];
  onHover: (hover: Hover | null) => void;
  onPreview: (projectId: string, span: Span | null) => void;
  ppd: number;
  project: Project;
  range: { days: number; start: number };
  span: Span | null;
}) {
  const { workspace, members } = useWorkspace();
  const router = useRouter();
  const schedule = useSchedule();
  const href = `/${workspace.slug}/projects/${project.id}`;
  const lead = members.find((member) => member.id === project.leadId);
  const commit = (next: Span) => {
    onPreview(project.id, next);
    schedule.mutate(
      { projectId: project.id, span: next },
      { onSettled: () => onPreview(project.id, null) }
    );
  };
  return (
    // Borders on the cells, not the row: the frozen cell then covers its own
    // border, so grid lines can't show through it when scrolled sideways.
    <div className="hover:bg-muted/30 flex" style={{ height: ROW }}>
      <div
        className="bg-background sticky left-0 z-20 flex shrink-0 items-center gap-2 border-r border-b px-4 text-sm"
        style={{ width: LEFT }}
      >
        <ProjectStatusIcon status={project.status} />
        <Link
          className="min-w-0 flex-1 truncate hover:underline"
          href={{ pathname: href }}
        >
          {project.name}
        </Link>
        <span className="text-muted-foreground text-xs tabular-nums">
          {percent(project.completedCount, project.issueCount)}%
        </span>
        {lead ? (
          <Avatar className="size-5 text-[9px]" name={lead.name} />
        ) : null}
      </div>
      <div
        className="relative shrink-0 border-b"
        style={{ width: range.days * ppd }}
      >
        {span ? (
          <Bar
            onCommit={commit}
            onHover={onHover}
            onOpen={() =>
              router.push(`/${workspace.slug}/projects/${project.id}`)
            }
            onPreview={(next) => onPreview(project.id, next)}
            ppd={ppd}
            project={project}
            rangeStart={range.start}
            span={span}
          />
        ) : (
          <button
            aria-label={`Schedule ${project.name}: click a day to start it there, for ${NEW_SPAN_DAYS / 7} weeks. Enter starts it today.`}
            className="text-muted-foreground hover:bg-muted/40 focus-visible:ring-ring absolute inset-0 text-left text-xs outline-none focus-visible:ring-2"
            onClick={(event) => {
              const offset =
                event.clientX -
                event.currentTarget.getBoundingClientRect().left;
              // A keyboard "click" has no position: start today.
              const start =
                event.detail === 0
                  ? today()
                  : range.start + Math.floor(offset / ppd);
              commit({ start, end: start + NEW_SPAN_DAYS - 1 });
            }}
            type="button"
          >
            <span
              className="sticky inline-block px-3"
              style={{ left: `calc(${LEFT} + 8px)` }}
            >
              Not scheduled. Click a day to place it.
            </span>
          </button>
        )}
        {milestones.map((milestone) => (
          <MilestoneMark
            href={href}
            key={milestone.id}
            milestone={milestone}
            onHover={onHover}
            ppd={ppd}
            rangeStart={range.start}
          />
        ))}
      </div>
    </div>
  );
}

const SELECT = "border-input bg-background h-7 border px-2 text-xs";

export default function RoadmapPage() {
  const { workspace, teams, ready } = useWorkspace();
  const [zoom, setZoom] = useState<Zoom>("months");
  const [teamId, setTeamId] = useState("");
  const [showFinished, setShowFinished] = useState(false);
  const [asTable, setAsTable] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const [previews, setPreviews] = useState<Record<string, Span>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const scrolled = useRef(false);
  const ppd = PX_PER_DAY[zoom];

  const timeline = useQuery({
    ...orpc.projects.timeline.queryOptions({
      input: { workspaceId: workspace.id, teamId: teamId || undefined },
    }),
    enabled: ready,
    placeholderData: keepPreviousData,
  });
  const onPreview = useCallback((projectId: string, span: Span | null) => {
    setPreviews((current) => {
      const next = { ...current };
      if (span) {
        next[projectId] = span;
      } else {
        delete next[projectId];
      }
      return next;
    });
  }, []);

  const { data } = timeline;
  const projects = useMemo(
    () =>
      (data?.projects ?? [])
        .filter((project) => showFinished || !FINISHED.has(project.status))
        .sort(
          (a, b) =>
            ORDER.indexOf(a.status) - ORDER.indexOf(b.status) ||
            (spanOf(a)?.start ?? Number.MAX_SAFE_INTEGER) -
              (spanOf(b)?.start ?? Number.MAX_SAFE_INTEGER)
        ),
    [data, showFinished]
  );
  const spans = projects
    .map((project) => previews[project.id] ?? spanOf(project))
    .filter((span): span is Span => span !== null);
  // The range only grows while dragging, so a bar never jumps away.
  const range = rangeFor(spans);

  const goToToday = useCallback(() => {
    const element = scroller.current;
    if (element) {
      element.scrollLeft = Math.max(0, (today() - range.start) * ppd - 160);
    }
  }, [range.start, ppd]);
  useLayoutEffect(() => {
    if (data && !scrolled.current && !asTable) {
      scrolled.current = true;
      goToToday();
    }
  }, [data, asTable, goToToday]);

  const groups = ORDER.map((status) => ({
    status,
    rows: projects.filter((project) => project.status === status),
  })).filter((group) => group.rows.length > 0);
  const height =
    HEADER +
    groups.reduce((sum, group) => sum + 28 + group.rows.length * ROW, 0);

  let body: React.ReactNode;
  if (!data) {
    body = timeline.error ? (
      <p className="p-8 text-sm">{timeline.error.message}</p>
    ) : (
      <Loader />
    );
  } else if (asTable) {
    body = <TableView data={{ ...data, projects }} />;
  } else if (projects.length === 0) {
    body = (
      <p className="text-muted-foreground p-8 text-sm">
        No projects{teamId ? " for this team" : ""} yet. Projects with start and
        target dates show up here as bars.
      </p>
    );
  } else {
    body = (
      <div
        className="relative [--roadmap-left:10rem] md:[--roadmap-left:300px]"
        style={{
          width: `calc(${LEFT} + ${range.days * ppd}px)`,
          minHeight: height,
        }}
      >
        <div
          className="bg-background sticky top-0 z-30 flex border-b"
          style={{ height: HEADER }}
        >
          <div
            className="bg-background text-muted-foreground sticky left-0 z-30 flex shrink-0 items-end border-r px-4 pb-1.5 text-xs"
            style={{ width: LEFT }}
          >
            Project
          </div>
          <Scale ppd={ppd} range={range} zoom={zoom} />
        </div>
        <Grid height={height} ppd={ppd} range={range} zoom={zoom} />
        {groups.map((group) => (
          <section key={group.status}>
            <h2
              className="text-muted-foreground sticky left-0 z-20 flex h-7 items-center gap-2 border-b bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))] px-4 text-xs font-medium"
              style={{ width: LEFT }}
            >
              <ProjectStatusIcon className="size-3.5" status={group.status} />
              {
                PROJECT_STATUSES.find((entry) => entry.value === group.status)
                  ?.label
              }
              <span className="tabular-nums">{group.rows.length}</span>
            </h2>
            {group.rows.map((project) => (
              <ProjectRow
                key={project.id}
                milestones={data.milestones.filter(
                  (milestone) => milestone.projectId === project.id
                )}
                onHover={setHover}
                onPreview={onPreview}
                ppd={ppd}
                project={project}
                range={range}
                span={previews[project.id] ?? spanOf(project)}
              />
            ))}
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Roadmap">
        <select
          aria-label="Zoom"
          className={SELECT}
          onChange={(event) => {
            const next = event.target.value;
            if (next === "weeks" || next === "months" || next === "quarters") {
              setZoom(next);
              scrolled.current = false;
            }
          }}
          value={zoom}
        >
          <option value="weeks">Weeks</option>
          <option value="months">Months</option>
          <option value="quarters">Quarters</option>
        </select>
        <select
          aria-label="Team"
          className={SELECT}
          onChange={(event) => setTeamId(event.target.value)}
          value={teamId}
        >
          <option value="">All teams</option>
          {teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>
        <Label className="flex items-center gap-1.5 px-2 text-xs font-normal">
          <Checkbox
            checked={showFinished}
            onCheckedChange={(checked) => setShowFinished(checked)}
          />
          Finished
        </Label>
        <Button
          disabled={asTable}
          onClick={goToToday}
          size="sm"
          variant="ghost"
        >
          Today
        </Button>
        <Button
          aria-pressed={asTable}
          onClick={() => {
            setAsTable((value) => !value);
            scrolled.current = false;
          }}
          size="sm"
          variant="ghost"
        >
          {asTable ? "Timeline" : "Table"}
        </Button>
      </PageHeader>
      <div
        className={cn(
          "min-h-0 flex-1 overflow-auto",
          timeline.isFetching && "opacity-90"
        )}
        ref={scroller}
      >
        {body}
      </div>
      {hover ? (
        <div
          className="bg-popover text-popover-foreground pointer-events-none fixed z-50 grid max-w-80 gap-0.5 rounded-md border px-2.5 py-2 text-xs shadow-md"
          style={{ left: Math.max(8, hover.x), top: hover.y }}
        >
          <span className="font-semibold">{hover.title}</span>
          {hover.lines.map((line) => (
            <span className="text-muted-foreground" key={line}>
              {line}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
