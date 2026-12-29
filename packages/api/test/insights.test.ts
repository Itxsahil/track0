import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { call, ORPCError } from "@orpc/server";
import {
  cycle,
  issueEvent,
  issue as issueTable,
} from "@track0/db/schema/tracker";
import { eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import {
  cycleBurndown,
  insightsOverview,
  percentile,
  weekStart,
} from "../src/services/insights";
import { createIssue } from "../src/services/issues";
import { createTeam } from "../src/services/teams";
import {
  addMember,
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  truncateAll,
} from "./helpers";

beforeAll(migrateFresh);
beforeEach(truncateAll);
// A test that stops the clock (see setSystemTime) never leaves it stopped.
afterEach(() => setSystemTime());

const DAY = 24 * 60 * 60 * 1000;
/** A Wednesday, so weeks are easy to follow: Monday is the 14th. */
const NOW = new Date("2026-12-16T12:00:00Z");
const at = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY);

async function setup() {
  const ada = await createUser("Ada Lovelace");
  const workspace = await createWorkspace(ada.id);
  const bob = await createUser("Bob Kahn");
  await addMember(workspace.id, bob.id);
  const W = { workspaceId: workspace.id };
  const eng = await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
  const ops = await createTeam(db, { ...W, key: "OPS", name: "Ops" });

  /** An issue with its timestamps set as if it happened days ago. */
  const issue = async (
    teamId: string,
    times: {
      assigneeId?: string;
      canceled?: number;
      completed?: number;
      created: number;
      started?: number;
    }
  ) => {
    const created = await createIssue(db, {
      ...W,
      teamId,
      actorId: ada.id,
      title: "Work",
      assigneeId: times.assigneeId,
    });
    await db
      .update(issueTable)
      .set({
        createdAt: at(times.created),
        startedAt: times.started === undefined ? null : at(times.started),
        completedAt: times.completed === undefined ? null : at(times.completed),
        canceledAt: times.canceled === undefined ? null : at(times.canceled),
      })
      .where(eq(issueTable.id, created.id));
    return created;
  };
  return { ada, bob, W, eng, ops, issue };
}

describe("insights helpers", () => {
  test("weeks start on Monday in UTC", () => {
    expect(weekStart(NOW).toISOString()).toBe("2026-12-14T00:00:00.000Z");
    expect(weekStart(new Date("2026-12-14T00:00:00Z")).toISOString()).toBe(
      "2026-12-14T00:00:00.000Z"
    );
    expect(weekStart(new Date("2026-12-13T23:59:00Z")).toISOString()).toBe(
      "2026-12-07T00:00:00.000Z"
    );
  });

  test("percentiles interpolate, and are null for nothing", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([4], 0.5)).toBe(4);
    expect(percentile([1, 3, 2, 4], 0.5)).toBe(2.5);
  });
});

describe("overview", () => {
  test("throughput, cycle time and the period before", async () => {
    const { W, eng, ops, bob, ada, issue } = await setup();
    // This week (Mon 14th onwards): two done, 2 and 4 days of work.
    await issue(eng.id, {
      created: 6,
      started: 4,
      completed: 2,
      assigneeId: bob.id,
    });
    await issue(eng.id, {
      created: 5,
      started: 5,
      completed: 1,
      assigneeId: bob.id,
    });
    // Last week: one done in 1 day, straight from creation (never started).
    await issue(ops.id, { created: 9, completed: 8, assigneeId: ada.id });
    // Canceled issues don't count as done.
    await issue(eng.id, { created: 3, canceled: 1 });
    // Two weeks before the range (weeks: 2): the previous period.
    await issue(eng.id, { created: 20, started: 19, completed: 16 });
    // Still in progress.
    await issue(eng.id, { created: 3, started: 2 });

    const result = await insightsOverview(db, { ...W, weeks: 2, now: NOW });
    expect(result.weeks).toEqual([
      { start: "2026-12-07", completed: 1, created: 5, medianCycleDays: 1 },
      { start: "2026-12-14", completed: 2, created: 0, medianCycleDays: 3 },
    ]);
    expect(result.totals).toMatchObject({
      completed: 3,
      previousCompleted: 1,
      created: 5,
      medianCycleDays: 2,
      previousMedianCycleDays: 3,
    });
    expect(result.people).toEqual([
      { userId: bob.id, name: "Bob Kahn", completed: 2, medianCycleDays: 3 },
      {
        userId: ada.id,
        name: "Ada Lovelace",
        completed: 1,
        medianCycleDays: 1,
      },
    ]);

    const engOnly = await insightsOverview(db, {
      ...W,
      weeks: 2,
      now: NOW,
      teamId: eng.id,
    });
    expect(engOnly.totals.completed).toBe(2);
  });

  test("only counts teams the caller can see", async () => {
    // The router reads the real clock, so stop it at NOW: otherwise the
    // issue below falls outside "the last 2 weeks" once NOW is that old.
    setSystemTime(NOW);
    const { W, ada, bob, issue } = await setup();
    const sec = await createTeam(db, {
      ...W,
      key: "SEC",
      name: "Security",
      private: true,
      creatorId: ada.id,
    });
    await issue(sec.id, { created: 1, started: 1, completed: 0 });
    const asBob = await call(
      appRouter.insights.overview,
      { ...W, weeks: 2 },
      { context: contextFor(bob) }
    );
    expect(asBob.totals.completed).toBe(0);
    const asAda = await call(
      appRouter.insights.overview,
      { ...W, weeks: 2 },
      { context: contextFor(ada) }
    );
    expect(asAda.totals.completed).toBe(1);
    const error = await call(
      appRouter.insights.overview,
      { ...W, teamId: sec.id },
      { context: contextFor(bob) }
    ).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error instanceof ORPCError && error.code).toBe("NOT_FOUND");
  });

  test("guests can't see insights", async () => {
    const { W } = await setup();
    const guest = await createUser("Gail Guest");
    await addMember(W.workspaceId, guest.id, "guest");
    const error = await call(
      appRouter.insights.overview,
      { ...W, weeks: 2 },
      { context: contextFor(guest) }
    ).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error instanceof ORPCError && error.code).toBe("FORBIDDEN");
  });
});

describe("cycle burndown", () => {
  test("follows issues joining, finishing and rolling out of the cycle", async () => {
    const { W, eng, ada, issue } = await setup();
    // Seven days from midnight on the 10th; "now" is midday on the 16th.
    const start = new Date("2026-12-10T00:00:00Z");
    const [current] = await db
      .insert(cycle)
      .values({
        ...W,
        teamId: eng.id,
        number: 1,
        startsAt: start,
        endsAt: new Date(start.getTime() + 7 * DAY),
      })
      .returning();
    const cycleId = current?.id ?? "";
    // In from the start, done after 2 days.
    const a = await issue(eng.id, { created: 7, started: 6, completed: 4 });
    // In from the start, canceled after 1 day.
    const b = await issue(eng.id, { created: 7, canceled: 5 });
    // Joins on day 1, still open.
    const c = await issue(eng.id, { created: 7 });
    // In from the start, moved out on day 3 (unfinished).
    const d = await issue(eng.id, { created: 7 });
    await db.update(issueTable).set({ cycleId }).where(eq(issueTable.id, a.id));
    await db.update(issueTable).set({ cycleId }).where(eq(issueTable.id, b.id));
    await db.update(issueTable).set({ cycleId }).where(eq(issueTable.id, c.id));
    // a, b and d were created straight into the cycle: no event. c joined
    // later, and d left later.
    await db.insert(issueEvent).values([
      {
        ...W,
        issueId: c.id,
        actorId: ada.id,
        type: "cycle_changed",
        data: { from: null, to: cycleId },
        createdAt: new Date(start.getTime() + 0.5 * DAY),
      },
      {
        ...W,
        issueId: d.id,
        actorId: ada.id,
        type: "cycle_changed",
        data: { from: cycleId, to: null },
        createdAt: new Date(start.getTime() + 2.5 * DAY),
      },
    ]);

    const result = await cycleBurndown(db, { ...W, cycleId, now: NOW });
    const scope = result.days.map((day) => day.scope);
    const remaining = result.days.map((day) => day.remaining);
    // Each midnight from the start; the end is after now, so still empty.
    // b is canceled on the 11th, a done and d moved out on the 12th.
    expect(scope).toEqual([3, 4, 4, 3, 3, 3, 3, null]);
    expect(remaining).toEqual([3, 4, 3, 1, 1, 1, 1, null]);
    expect(result.days[0]?.ideal).toBe(3);
    expect(result.days.at(-1)?.ideal).toBe(0);
  });
});
