"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { cn } from "@track0/ui/lib/utils";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import {
  ColumnChart,
  formatNumber,
  LineChart,
  StatTile,
} from "@/components/charts";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { Avatar } from "@/lib/issue-meta";
import type { InsightsOverview } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

type Overview = InsightsOverview;

const RANGES = [4, 12, 26, 52] as const;
const DEFAULT_WEEKS = 12;

const dayFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const shortDate = (iso: string) =>
  dayFormat.format(new Date(`${iso}T00:00:00Z`));
const weekOf = (iso: string) => `Week of ${shortDate(iso)}`;

const days = (value: number | null) =>
  value === null
    ? "–"
    : `${formatNumber(value)} ${value === 1 ? "day" : "days"}`;

/** The change against the period before, as words with an arrow. */
function change(
  current: number | null,
  previous: number | null,
  weeks: number,
  { lowerIsBetter = false, unit = "" } = {}
) {
  if (current === null || previous === null || current === previous) {
    return previous === null || current === null
      ? null
      : { better: true, text: `Same as the ${weeks} weeks before` };
  }
  const up = current > previous;
  const amount = formatNumber(Math.abs(current - previous));
  return {
    better: up !== lowerIsBetter,
    text: `${up ? "▲" : "▼"} ${amount}${unit} ${up ? "more" : "less"} than the ${weeks} weeks before`,
  };
}

function Filters({ weeks, teamId }: { teamId: string; weeks: number }) {
  const { teams } = useWorkspace();
  const params = useSearchParams();
  // The App Router follows history.replaceState, as the issue filters do.
  const set = (key: string, value: string, fallback: string) => {
    const next = new URLSearchParams(params);
    if (value === fallback) {
      next.delete(key);
    } else {
      next.set(key, value);
    }
    const query = next.toString();
    window.history.replaceState(null, "", query ? `?${query}` : "?");
  };
  const select = "border-input bg-background h-7 border px-2 text-xs";
  return (
    <>
      <select
        aria-label="Time range"
        className={select}
        onChange={(event) =>
          set("weeks", event.target.value, String(DEFAULT_WEEKS))
        }
        value={weeks}
      >
        {RANGES.map((range) => (
          <option key={range} value={range}>
            Last {range} weeks
          </option>
        ))}
      </select>
      <select
        aria-label="Team"
        className={select}
        onChange={(event) => set("team", event.target.value, "")}
        value={teamId}
      >
        <option value="">All teams</option>
        {teams.map((team) => (
          <option key={team.id} value={team.id}>
            {team.name}
          </option>
        ))}
      </select>
    </>
  );
}

function People({ people }: { people: Overview["people"] }) {
  const most = Math.max(1, ...people.map((person) => person.completed));
  if (people.length === 0) {
    return (
      <p className="text-muted-foreground rounded-lg border p-4 text-sm">
        Nothing was finished in this period.
      </p>
    );
  }
  return (
    <div className="overflow-hidden rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-muted-foreground text-xs">
          <tr>
            <th className="px-4 py-2 text-left font-medium" scope="col">
              Assignee
            </th>
            <th className="px-4 py-2 text-left font-medium" scope="col">
              Completed
            </th>
            <th className="px-4 py-2 text-right font-medium" scope="col">
              Median cycle time
            </th>
          </tr>
        </thead>
        <tbody>
          {people.map((person) => (
            <tr className="border-t" key={person.userId ?? "unassigned"}>
              <th className="px-4 py-2 text-left font-normal" scope="row">
                <span className="flex items-center gap-2">
                  {person.userId ? <Avatar name={person.name} /> : null}
                  <span
                    className={cn(!person.userId && "text-muted-foreground")}
                  >
                    {person.name}
                  </span>
                </span>
              </th>
              <td className="px-4 py-2">
                <span className="flex items-center gap-3">
                  <span className="w-6 text-right tabular-nums">
                    {person.completed}
                  </span>
                  <span className="bg-muted h-2 max-w-48 flex-1 rounded-full">
                    <span
                      className="block h-2 rounded-full"
                      style={{
                        background: "var(--series-1)",
                        width: `${(person.completed / most) * 100}%`,
                      }}
                    />
                  </span>
                </span>
              </td>
              <td className="px-4 py-2 text-right tabular-nums">
                {days(person.medianCycleDays)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Report({ data, weeks }: { data: Overview; weeks: number }) {
  const { totals } = data;
  const labels = data.weeks.map((week) => week.start);
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          change={change(totals.completed, totals.previousCompleted, weeks)}
          label="Completed"
          value={formatNumber(totals.completed)}
        />
        <StatTile
          change={change(
            totals.medianCycleDays,
            totals.previousMedianCycleDays,
            weeks,
            { lowerIsBetter: true, unit: " days" }
          )}
          label="Median cycle time"
          value={days(totals.medianCycleDays)}
        />
        <StatTile label="Created" value={formatNumber(totals.created)} />
        <StatTile
          label="In progress now"
          value={formatNumber(totals.inProgress)}
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <ColumnChart
          label={weekOf}
          labels={labels}
          series={[
            {
              key: "completed",
              name: "Completed",
              color: "var(--series-1)",
              values: data.weeks.map((week) => week.completed),
            },
            {
              key: "created",
              name: "Created",
              color: "var(--series-2)",
              values: data.weeks.map((week) => week.created),
            },
          ]}
          subtitle="Issues finished and opened each week"
          tick={shortDate}
          title="Throughput"
        />
        <LineChart
          label={weekOf}
          labels={labels}
          series={[
            {
              key: "cycle",
              name: "Median cycle time",
              color: "var(--series-1)",
              values: data.weeks.map((week) => week.medianCycleDays),
            },
          ]}
          subtitle="Median days from started to done, by the week it finished"
          tick={shortDate}
          title="Cycle time"
          unit="d"
        />
      </div>
      <section className="grid gap-2">
        <h2 className="text-sm font-medium">By assignee</h2>
        <People people={data.people} />
      </section>
      <p className="text-muted-foreground text-xs">
        Weeks start on Monday (UTC). Canceled issues don't count as done. Cycle
        time runs from when work started, or from creation for issues that went
        straight to done.
      </p>
    </div>
  );
}

function Insights() {
  const { workspace, teams, ready } = useWorkspace();
  const params = useSearchParams();
  const weeksParam = Number(params.get("weeks"));
  const weeks = RANGES.find((range) => range === weeksParam) ?? DEFAULT_WEEKS;
  const team = teams.find((entry) => entry.id === params.get("team"));
  const overview = useQuery({
    ...orpc.insights.overview.queryOptions({
      input: { workspaceId: workspace.id, weeks, teamId: team?.id },
    }),
    enabled: ready,
    placeholderData: keepPreviousData,
  });
  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Insights">
        <Filters teamId={team?.id ?? ""} weeks={weeks} />
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-6xl p-6">
          {overview.data ? (
            <div
              className={cn(
                "transition-opacity",
                overview.isFetching && "opacity-60"
              )}
            >
              <Report data={overview.data} weeks={weeks} />
            </div>
          ) : (
            <Loader />
          )}
          {overview.error ? (
            <p className="text-sm text-red-600">{overview.error.message}</p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default function InsightsPage() {
  return (
    <Suspense fallback={<Loader />}>
      <Insights />
    </Suspense>
  );
}
