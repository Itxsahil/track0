"use client";

import { Button } from "@track0/ui/components/button";
import { cn } from "@track0/ui/lib/utils";
import { useCallback, useRef, useState } from "react";

/*
 * Small SVG charts for insights: columns and lines over one x axis. Every
 * chart has hover and keyboard readouts (one transparent button per x
 * position) and a table view with the same numbers.
 */

export interface Series {
  color: string;
  key: string;
  name: string;
  values: (number | null)[];
}

export interface ReferenceSeries {
  key: string;
  name: string;
  values: (number | null)[];
}

const PLOT_HEIGHT = 180;
const AXIS_BAND = 22;
const LEFT = 36;
const RIGHT = 44;
const TOP = 10;
const BAR_MAX = 24;
const GAP = 2;
const RADIUS = 4;

export const formatNumber = (value: number | null, unit = "") =>
  value === null
    ? "–"
    : `${new Intl.NumberFormat("en", { maximumFractionDigits: 1 }).format(value)}${unit}`;

/**
 * The element's width, kept up to date. A callback ref, so a chart that
 * comes back after the table view is measured again.
 */
function useWidth() {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) {
      return;
    }
    const next = new ResizeObserver(([entry]) => {
      setWidth(entry?.contentRect.width ?? 0);
    });
    next.observe(element);
    observer.current = next;
  }, []);
  return { ref, width };
}

/** Round tick values from zero up past the largest value. */
export function niceTicks(max: number, count = 4): number[] {
  const top = Math.max(max, 1);
  const raw = top / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 5, 10].map((factor) => factor * power).find((s) => s >= raw) ??
    power * 10;
  const whole = Math.max(1, step);
  const ticks: number[] = [];
  for (let tick = 0; tick < top + whole; tick += whole) {
    ticks.push(Math.round(tick * 100) / 100);
  }
  return ticks;
}

/** A bar with a rounded top and a square base. */
function barPath(x: number, y: number, width: number, height: number) {
  const r = Math.min(RADIUS, width / 2, height);
  const base = y + height;
  return [
    `M${x},${base}`,
    `V${y + r}`,
    `Q${x},${y} ${x + r},${y}`,
    `H${x + width - r}`,
    `Q${x + width},${y} ${x + width},${y + r}`,
    `V${base}`,
    "Z",
  ].join(" ");
}

interface Frame {
  labels: string[];
  max: number;
  width: number;
}

function scales({ labels, max, width }: Frame) {
  const ticks = niceTicks(max);
  const top = ticks.at(-1) ?? 1;
  const plotWidth = Math.max(0, width - LEFT - RIGHT);
  const band = labels.length > 0 ? plotWidth / labels.length : plotWidth;
  return {
    band,
    plotWidth,
    ticks,
    center: (index: number) => LEFT + band * index + band / 2,
    y: (value: number) => TOP + PLOT_HEIGHT - (value / top) * PLOT_HEIGHT,
  };
}

/** Gridlines, y ticks and as many x labels as fit side by side. */
function Axes({
  frame,
  xLabel,
}: {
  frame: Frame;
  xLabel: (label: string) => string;
}) {
  const { ticks, y, center, band } = scales(frame);
  const every = Math.max(1, Math.ceil(56 / Math.max(band, 1)));
  return (
    <g className="text-muted-foreground fill-current text-[10px] tabular-nums">
      {ticks.map((tick) => (
        <g key={tick}>
          <line
            stroke={tick === 0 ? "var(--chart-axis)" : "var(--chart-grid)"}
            strokeWidth={1}
            x1={LEFT}
            x2={frame.width - RIGHT}
            y1={y(tick)}
            y2={y(tick)}
          />
          <text
            dominantBaseline="middle"
            textAnchor="end"
            x={LEFT - 6}
            y={y(tick)}
          >
            {formatNumber(tick)}
          </text>
        </g>
      ))}
      {frame.labels.map((label, index) =>
        index % every === 0 ? (
          <text
            key={label}
            textAnchor="middle"
            x={center(index)}
            y={TOP + PLOT_HEIGHT + 15}
          >
            {xLabel(label)}
          </text>
        ) : null
      )}
    </g>
  );
}

/** One focusable, hoverable strip per x position, carrying its values. */
function HitTargets({
  frame,
  describe,
  onActive,
}: {
  describe: (index: number) => string;
  frame: Frame;
  onActive: (index: number | null) => void;
}) {
  const { band } = scales(frame);
  return (
    <div
      className="absolute flex"
      onPointerLeave={() => onActive(null)}
      style={{
        left: LEFT,
        top: TOP,
        height: PLOT_HEIGHT,
        width: band * frame.labels.length,
      }}
    >
      {frame.labels.map((label, index) => (
        <button
          aria-label={describe(index)}
          className="focus-visible:ring-ring h-full flex-1 rounded-sm outline-none focus-visible:ring-2"
          key={label}
          onBlur={() => onActive(null)}
          onFocus={() => onActive(index)}
          onPointerEnter={() => onActive(index)}
          tabIndex={0}
          type="button"
        />
      ))}
    </div>
  );
}

/** The readout for one x position: values first, then their names. */
function Tooltip({
  frame,
  index,
  title,
  rows,
}: {
  frame: Frame;
  index: number;
  rows: Row[];
  title: string;
}) {
  const { center } = scales(frame);
  const x = center(index);
  const flip = x > frame.width * 0.6;
  return (
    <div
      className="bg-popover text-popover-foreground pointer-events-none absolute z-10 grid min-w-32 gap-1 rounded-md border px-2.5 py-2 text-xs shadow-md"
      style={{
        top: TOP,
        left: flip ? undefined : x + 12,
        right: flip ? frame.width - x + 12 : undefined,
      }}
    >
      <div className="text-muted-foreground">{title}</div>
      {rows.map((row) => (
        <div className="flex items-center gap-2" key={row.name}>
          <svg aria-hidden="true" className="shrink-0" height="2" width="12">
            <line
              stroke={row.color ?? "currentColor"}
              strokeDasharray={row.dashed ? "3 2" : undefined}
              strokeWidth={2}
              x1="0"
              x2="12"
              y1="1"
              y2="1"
            />
          </svg>
          <span className="font-semibold tabular-nums">{row.value}</span>
          <span className="text-muted-foreground">{row.name}</span>
        </div>
      ))}
    </div>
  );
}

function Legend({
  series,
  reference,
  mark,
}: {
  mark: "bar" | "line";
  reference?: ReferenceSeries;
  series: Series[];
}) {
  return (
    <ul className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {series.map((entry) => (
        <li className="flex items-center gap-1.5" key={entry.key}>
          {mark === "bar" ? (
            <span
              className="size-2.5 rounded-[3px]"
              style={{ background: entry.color }}
            />
          ) : (
            <span className="h-0.5 w-3.5" style={{ background: entry.color }} />
          )}
          {entry.name}
        </li>
      ))}
      {reference ? (
        <li className="flex items-center gap-1.5">
          <svg aria-hidden="true" height="2" width="14">
            <line
              stroke="currentColor"
              strokeDasharray="4 3"
              strokeWidth={1.5}
              x1="0"
              x2="14"
              y1="1"
              y2="1"
            />
          </svg>
          {reference.name}
        </li>
      ) : null}
    </ul>
  );
}

function DataTable({
  labels,
  label,
  series,
  reference,
  unit,
}: {
  label: (value: string) => string;
  labels: string[];
  reference?: ReferenceSeries;
  series: Series[];
  unit?: string;
}) {
  const columns = reference ? [...series, reference] : series;
  return (
    <div className="max-h-64 overflow-auto rounded-md border">
      <table className="w-full text-xs">
        <thead className="bg-muted/50 text-muted-foreground sticky top-0">
          <tr>
            <th className="px-3 py-1.5 text-left font-medium" scope="col">
              Date
            </th>
            {columns.map((column) => (
              <th
                className="px-3 py-1.5 text-right font-medium"
                key={column.key}
                scope="col"
              >
                {column.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {labels.map((entry, index) => (
            <tr className="border-t" key={entry}>
              <th className="px-3 py-1 text-left font-normal" scope="row">
                {label(entry)}
              </th>
              {columns.map((column) => (
                <td className="px-3 py-1 text-right" key={column.key}>
                  {formatNumber(column.values[index] ?? null, unit)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface ChartProps {
  /** Text for an x position, in the tooltip and the table. */
  label: (value: string) => string;
  labels: string[];
  reference?: ReferenceSeries;
  series: Series[];
  subtitle?: string;
  /** Text for an x position under the axis (short). */
  tick: (value: string) => string;
  title: string;
  unit?: string;
}

/** The card around a chart: title, legend, and a chart / table switch. */
function ChartCard({
  props,
  mark,
  children,
}: {
  children: (frame: Frame) => React.ReactNode;
  mark: "bar" | "line";
  props: ChartProps;
}) {
  const { ref, width } = useWidth();
  const [table, setTable] = useState(false);
  const all = [...props.series, ...(props.reference ? [props.reference] : [])];
  const max = Math.max(
    0,
    ...all.flatMap((entry) =>
      entry.values.filter((value): value is number => value !== null)
    )
  );
  const legend = props.series.length > 1 || props.reference !== undefined;
  return (
    <figure className="grid gap-3 rounded-lg border p-4">
      <figcaption className="flex items-start gap-3">
        <div className="grid gap-0.5">
          <span className="text-sm font-medium">{props.title}</span>
          {props.subtitle ? (
            <span className="text-muted-foreground text-xs">
              {props.subtitle}
            </span>
          ) : null}
        </div>
        <Button
          aria-pressed={table}
          className="ml-auto"
          onClick={() => setTable((value) => !value)}
          size="xs"
          variant="ghost"
        >
          {table ? "Chart" : "Table"}
        </Button>
      </figcaption>
      {legend ? (
        <Legend mark={mark} reference={props.reference} series={props.series} />
      ) : null}
      {table ? (
        <DataTable
          label={props.label}
          labels={props.labels}
          reference={props.reference}
          series={props.series}
          unit={props.unit}
        />
      ) : (
        <div
          className="relative"
          ref={ref}
          style={{ height: TOP + PLOT_HEIGHT + AXIS_BAND }}
        >
          {width > 0 ? children({ labels: props.labels, max, width }) : null}
        </div>
      )}
    </figure>
  );
}

interface Row {
  color?: string;
  dashed?: boolean;
  name: string;
  value: string;
}

function rowsAt(props: ChartProps, index: number, withReference: boolean) {
  const rows: Row[] = props.series.map((entry) => ({
    color: entry.color,
    name: entry.name,
    value: formatNumber(entry.values[index] ?? null, props.unit),
  }));
  if (withReference && props.reference) {
    rows.push({
      color: "var(--muted-foreground)",
      name: props.reference.name,
      value: formatNumber(props.reference.values[index] ?? null, props.unit),
      dashed: true,
    });
  }
  return rows;
}

function describeAt(props: ChartProps, index: number) {
  const label = props.labels[index] ?? "";
  const values = rowsAt(props, index, true)
    .map((row) => `${row.name} ${row.value}`)
    .join(", ");
  return `${props.label(label)}: ${values}`;
}

/** Grouped columns, one group per x position. */
export function ColumnChart(props: ChartProps) {
  const [active, setActive] = useState<number | null>(null);
  return (
    <ChartCard mark="bar" props={props}>
      {(frame) => {
        const { band, center, y } = scales(frame);
        const count = props.series.length;
        const barWidth = Math.max(
          2,
          Math.min(BAR_MAX, (band * 0.7 - GAP * (count - 1)) / count)
        );
        const groupWidth = barWidth * count + GAP * (count - 1);
        return (
          <>
            <svg
              aria-label={props.title}
              className="absolute inset-0"
              height={TOP + PLOT_HEIGHT + AXIS_BAND}
              role="img"
              width={frame.width}
            >
              {active === null ? null : (
                <rect
                  className="fill-muted"
                  height={PLOT_HEIGHT}
                  width={band}
                  x={center(active) - band / 2}
                  y={TOP}
                />
              )}
              <Axes frame={frame} xLabel={props.tick} />
              {props.labels.map((label, index) => (
                <g key={label}>
                  {props.series.map((entry, slot) => {
                    const value = entry.values[index] ?? 0;
                    if (value <= 0) {
                      return null;
                    }
                    const x =
                      center(index) - groupWidth / 2 + slot * (barWidth + GAP);
                    return (
                      <path
                        d={barPath(x, y(value), barWidth, y(0) - y(value))}
                        fill={entry.color}
                        key={entry.key}
                      />
                    );
                  })}
                </g>
              ))}
            </svg>
            <HitTargets
              describe={(index) => describeAt(props, index)}
              frame={frame}
              onActive={setActive}
            />
            {active === null ? null : (
              <Tooltip
                frame={frame}
                index={active}
                rows={rowsAt(props, active, true)}
                title={props.label(props.labels[active] ?? "")}
              />
            )}
          </>
        );
      }}
    </ChartCard>
  );
}

/** Splits a line where values are missing. */
function linePaths(
  values: (number | null)[],
  x: (index: number) => number,
  y: (value: number) => number
): string[] {
  const paths: string[] = [];
  let current = "";
  values.forEach((value, index) => {
    if (value === null) {
      if (current) {
        paths.push(current);
      }
      current = "";
      return;
    }
    current += `${current ? "L" : "M"}${x(index)},${y(value)}`;
  });
  if (current) {
    paths.push(current);
  }
  return paths;
}

const lastIndex = (values: (number | null)[]) =>
  values.findLastIndex((value) => value !== null);

/** Lines over the x positions, with a crosshair readout. */
export function LineChart(props: ChartProps) {
  const [active, setActive] = useState<number | null>(null);
  return (
    <ChartCard mark="line" props={props}>
      {(frame) => {
        const { center, y } = scales(frame);
        const { reference } = props;
        return (
          <>
            <svg
              aria-label={props.title}
              className="absolute inset-0"
              height={TOP + PLOT_HEIGHT + AXIS_BAND}
              role="img"
              width={frame.width}
            >
              <Axes frame={frame} xLabel={props.tick} />
              {reference
                ? linePaths(reference.values, center, y).map((d) => (
                    <path
                      className="stroke-muted-foreground"
                      d={d}
                      fill="none"
                      key={d}
                      strokeDasharray="6 4"
                      strokeWidth={1.5}
                    />
                  ))
                : null}
              {active === null ? null : (
                <line
                  stroke="var(--chart-axis)"
                  strokeWidth={1}
                  x1={center(active)}
                  x2={center(active)}
                  y1={TOP}
                  y2={TOP + PLOT_HEIGHT}
                />
              )}
              {props.series.map((entry) =>
                linePaths(entry.values, center, y).map((d) => (
                  <path
                    d={d}
                    fill="none"
                    key={`${entry.key}${d}`}
                    stroke={entry.color}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                  />
                ))
              )}
              {props.series.map((entry) => {
                const index = active ?? lastIndex(entry.values);
                const value = entry.values[index] ?? null;
                if (index < 0 || value === null) {
                  return null;
                }
                return (
                  <g key={entry.key}>
                    <circle
                      className="stroke-background"
                      cx={center(index)}
                      cy={y(value)}
                      fill={entry.color}
                      r={4.5}
                      strokeWidth={2}
                    />
                    {active === null ? (
                      <text
                        className="fill-foreground text-[11px] font-medium tabular-nums"
                        dominantBaseline="middle"
                        x={center(index) + 9}
                        y={y(value)}
                      >
                        {formatNumber(value, props.unit)}
                      </text>
                    ) : null}
                  </g>
                );
              })}
            </svg>
            <HitTargets
              describe={(index) => describeAt(props, index)}
              frame={frame}
              onActive={setActive}
            />
            {active === null ? null : (
              <Tooltip
                frame={frame}
                index={active}
                rows={rowsAt(props, active, true)}
                title={props.label(props.labels[active] ?? "")}
              />
            )}
          </>
        );
      }}
    </ChartCard>
  );
}

/** A headline number with its change against the period before. */
export function StatTile({
  label,
  value,
  change,
  className,
}: {
  change?: { better: boolean; text: string } | null;
  className?: string;
  label: string;
  value: string;
}) {
  return (
    <div className={cn("grid gap-1 rounded-lg border p-4", className)}>
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="text-2xl font-semibold">{value}</span>
      {change ? (
        <span
          className="text-xs"
          style={{
            color: change.better ? "var(--delta-good)" : "var(--delta-bad)",
          }}
        >
          {change.text}
        </span>
      ) : (
        <span className="text-muted-foreground text-xs">&nbsp;</span>
      )}
    </div>
  );
}
