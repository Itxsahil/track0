"use client";

import { dayInZone } from "@track0/api/time-zone";
import { Button } from "@track0/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@track0/ui/components/popover";
import { cn } from "@track0/ui/lib/utils";
import {
  CalendarIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const DAYS_SHOWN = 42;

const LABEL_FORMAT = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const MONTH_FORMAT = new Intl.DateTimeFormat("en", {
  month: "long",
  year: "numeric",
});
const DAY_NAME_FORMAT = new Intl.DateTimeFormat("en", { dateStyle: "full" });

/** Reads a `YYYY-MM-DD` string as a local date, or null if it isn't one. */
function parseIso(value: string | null | undefined) {
  const [year, month, day] = (value ?? "").split("-").map(Number);
  if (!(year && month && day)) {
    return null;
  }
  const date = new Date(year, month - 1, day);
  // Reject dates that roll over, such as 2026-02-31.
  return date.getMonth() === month - 1 ? date : null;
}

function toIso(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function addDays(date: Date, days: number) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** The same day in another month, kept inside that month (Jan 31 → Feb 28). */
function addMonths(date: Date, months: number) {
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(
    target.getFullYear(),
    target.getMonth() + 1,
    0
  ).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return target;
}

function today() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Six weeks from the Sunday on or before the first of the month. */
function monthGrid(month: Date) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -first.getDay());
  return Array.from({ length: DAYS_SHOWN }, (_, index) =>
    addDays(start, index)
  );
}

const KEY_STEPS: Record<string, (date: Date) => Date> = {
  ArrowLeft: (date) => addDays(date, -1),
  ArrowRight: (date) => addDays(date, 1),
  ArrowUp: (date) => addDays(date, -7),
  ArrowDown: (date) => addDays(date, 7),
  Home: (date) => addDays(date, -date.getDay()),
  End: (date) => addDays(date, 6 - date.getDay()),
  PageUp: (date) => addMonths(date, -1),
  PageDown: (date) => addMonths(date, 1),
};

function Calendar({
  selected,
  onSelect,
  gridRef,
  fromIso,
  todayIso,
}: {
  selected: Date | null;
  onSelect: (date: Date) => void;
  gridRef: React.RefObject<HTMLTableElement | null>;
  /** The first day that can be picked, as `YYYY-MM-DD`. */
  fromIso?: string;
  /** Today, as `YYYY-MM-DD`: this browser's, or a team's (its time zone). */
  todayIso: string;
}) {
  // The day that takes keyboard focus; its month is the one shown.
  const [focused, setFocused] = useState(
    selected ?? parseIso(fromIso ?? null) ?? parseIso(todayIso) ?? today()
  );
  const focusedIso = toIso(focused);
  const selectedIso = selected ? toIso(selected) : null;

  function onDayKeyDown(event: React.KeyboardEvent) {
    const step = KEY_STEPS[event.key];
    if (!step) {
      return;
    }
    event.preventDefault();
    const next = step(focused);
    // Render the new month first, so the day's button exists to focus.
    flushSync(() => setFocused(next));
    gridRef.current
      ?.querySelector<HTMLButtonElement>(`[data-day="${toIso(next)}"]`)
      ?.focus();
  }

  return (
    <div className="grid w-64 gap-2">
      <div className="flex items-center justify-between gap-1 pl-1.5">
        <span aria-live="polite" className="text-sm font-medium">
          {MONTH_FORMAT.format(focused)}
        </span>
        <span className="flex">
          <Button
            aria-label="Previous month"
            onClick={() => setFocused(addMonths(focused, -1))}
            size="icon-xs"
            variant="ghost"
          >
            <ChevronLeftIcon />
          </Button>
          <Button
            aria-label="Next month"
            onClick={() => setFocused(addMonths(focused, 1))}
            size="icon-xs"
            variant="ghost"
          >
            <ChevronRightIcon />
          </Button>
        </span>
      </div>
      <table
        aria-label={MONTH_FORMAT.format(focused)}
        className="w-full table-fixed border-collapse"
        ref={gridRef}
      >
        <thead>
          <tr>
            {WEEKDAYS.map((day) => (
              <th
                className="text-muted-foreground h-7 text-center text-[11px] font-medium"
                key={day}
                scope="col"
              >
                {day}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {chunkWeeks(monthGrid(focused)).map((week) => (
            <tr key={week.key}>
              {week.days.map((day) => {
                const iso = toIso(day);
                const outside = day.getMonth() !== focused.getMonth();
                const isSelected = iso === selectedIso;
                // ISO dates sort as text, so this compares the days.
                const tooEarly = fromIso !== undefined && iso < fromIso;
                return (
                  <td className="p-px text-center" key={iso}>
                    <button
                      aria-current={iso === todayIso ? "date" : undefined}
                      aria-label={DAY_NAME_FORMAT.format(day)}
                      aria-pressed={isSelected}
                      className={cn(
                        "focus-visible:ring-ring/50 mx-auto flex size-8 items-center justify-center rounded-md text-xs tabular-nums transition-colors outline-none focus-visible:ring-3",
                        isSelected
                          ? "bg-brand font-medium text-white"
                          : "hover:bg-muted",
                        !isSelected && outside && "text-muted-foreground/50",
                        tooEarly &&
                          "text-muted-foreground/40 cursor-not-allowed line-through hover:bg-transparent",
                        !isSelected &&
                          iso === todayIso &&
                          "text-brand font-semibold"
                      )}
                      data-day={iso}
                      disabled={tooEarly}
                      onClick={() => onSelect(day)}
                      onKeyDown={onDayKeyDown}
                      tabIndex={iso === focusedIso ? 0 : -1}
                      type="button"
                    >
                      {day.getDate()}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Splits the grid into weeks, each keyed by its Sunday. */
function chunkWeeks(days: Date[]) {
  const weeks: { key: string; days: Date[] }[] = [];
  for (let index = 0; index < days.length; index += 7) {
    const week = days.slice(index, index + 7);
    weeks.push({ key: week.map(toIso).join(), days: week });
  }
  return weeks;
}

/**
 * Picks a day from a calendar in a popover. Values are `YYYY-MM-DD`
 * strings, as the API stores dates, and null when there's none.
 */
export function DatePicker({
  value,
  onChange,
  label,
  id,
  disabled,
  placeholder = "Set date",
  clearable = true,
  variant = "ghost",
  className,
  fromDate,
  timeZone,
}: {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  /** Names the picker for screen readers when no `<label>` points at `id`. */
  label?: string;
  id?: string;
  disabled?: boolean;
  placeholder?: string;
  /** Offers "Clear" in the popover, for dates that can be left unset. */
  clearable?: boolean;
  /** `ghost` for property panels, `outline` to sit with form inputs. */
  variant?: "ghost" | "outline";
  className?: string;
  /** The first day that can be picked, as `YYYY-MM-DD`; earlier days are off. */
  fromDate?: string;
  /**
   * Days are a team's days in this time zone (its cycles), so "today" is
   * the team's today. This browser's own when not given.
   */
  timeZone?: string;
}) {
  const [open, setOpen] = useState(false);
  const gridRef = useRef<HTMLTableElement>(null);
  const selected = parseIso(value);
  const text = selected ? LABEL_FORMAT.format(selected) : placeholder;
  const todayIso = timeZone ? dayInZone(new Date(), timeZone) : toIso(today());

  function pick(next: string | null) {
    setOpen(false);
    if (next !== (value || null)) {
      onChange(next);
    }
  }

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={label ? `${label}: ${text}` : undefined}
            className={cn(
              "justify-start font-normal",
              variant === "outline" && "h-9 w-full px-2.5",
              className
            )}
            disabled={disabled}
            id={id}
            size="sm"
            variant={variant}
          />
        }
      >
        <CalendarIcon className="text-muted-foreground" />
        <span className={cn("truncate", !selected && "text-muted-foreground")}>
          {text}
        </span>
      </PopoverTrigger>
      <PopoverContent
        // Start on the selected day (or today), as a native picker does.
        initialFocus={() =>
          gridRef.current?.querySelector<HTMLElement>('[tabindex="0"]') ?? true
        }
      >
        <Calendar
          fromIso={fromDate}
          gridRef={gridRef}
          onSelect={(date) => pick(toIso(date))}
          selected={selected}
          todayIso={todayIso}
        />
        <div className="mt-2 flex justify-between gap-2 border-t pt-2">
          {fromDate !== undefined && todayIso < fromDate ? (
            <span />
          ) : (
            <Button onClick={() => pick(todayIso)} size="xs" variant="ghost">
              Today
            </Button>
          )}
          {clearable && selected ? (
            <Button onClick={() => pick(null)} size="xs" variant="ghost">
              <XIcon />
              Clear
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
