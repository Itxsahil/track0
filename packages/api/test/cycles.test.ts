import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { createMemoryMailer } from "@track0/email";

import { runScheduledJobs } from "../src/jobs";
import { appRouter } from "../src/routers/index";
import {
  createCycle,
  deleteCycle,
  listCycles,
  rolloverDueCycles,
  updateCycle,
  updateCycleSettings,
} from "../src/services/cycles";
import {
  createIssue,
  listIssueActivity,
  listIssues,
  updateIssue,
} from "../src/services/issues";
import { createTeam } from "../src/services/teams";
import {
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  recordingPublish,
  truncateAll,
} from "./helpers";

beforeAll(migrateFresh);
beforeEach(truncateAll);

const DAY = 24 * 60 * 60 * 1000;
const at = (iso: string) => new Date(iso);

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const state = (name: string) => {
    const found = team.states.find((candidate) => candidate.name === name);
    if (!found) {
      throw new Error(`No state named ${name}`);
    }
    return found;
  };
  const issue = (
    title: string,
    extra: { stateId?: string; cycleId?: string } = {}
  ) =>
    createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title,
      ...extra,
    });
  return { owner, workspace, team, state, issue };
}

async function expectORPCError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect(error instanceof ORPCError ? error.code : null).toBe(code);
}

/** When the tests' cycles are planned: before any of them starts. */
const PLANNED = at("2027-01-01T00:00:00Z");

describe("cycles", () => {
  test("numbers cycles per team and rejects overlapping dates", async () => {
    const { workspace, team } = await setup();
    const first = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-18T00:00:00Z"),
      },
      PLANNED
    );
    const second = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-18T00:00:00Z"),
        endsAt: at("2027-02-01T00:00:00Z"),
      },
      PLANNED
    );
    expect([first.number, second.number]).toEqual([1, 2]);

    await expectORPCError(
      createCycle(
        db,
        {
          workspaceId: workspace.id,
          teamId: team.id,
          startsAt: at("2027-01-10T00:00:00Z"),
          endsAt: at("2027-01-20T00:00:00Z"),
        },
        PLANNED
      ),
      "BAD_REQUEST"
    );
    await expectORPCError(
      updateCycle(
        db,
        {
          workspaceId: workspace.id,
          cycleId: second.id,
          startsAt: at("2027-01-17T00:00:00Z"),
        },
        PLANNED
      ),
      "BAD_REQUEST"
    );
    await expectORPCError(
      createCycle(
        db,
        {
          workspaceId: workspace.id,
          teamId: team.id,
          startsAt: at("2027-03-01T00:00:00Z"),
          endsAt: at("2027-03-01T00:00:00Z"),
        },
        PLANNED
      ),
      "BAD_REQUEST"
    );
  });

  test("turning cycles on plans the first cycle and the upcoming ones", async () => {
    const { workspace, team } = await setup();
    const now = at("2027-01-06T09:00:00Z");
    await updateCycleSettings(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: true,
        cycleDurationWeeks: 1,
        upcomingCycleCount: 2,
        firstCycleStartsAt: at("2027-01-04T00:00:00Z"),
      },
      PLANNED
    );
    const cycles = await listCycles(db, workspace.id, team.id, now);
    expect(cycles.map((row) => row.startsAt.toISOString())).toEqual([
      "2027-01-04T00:00:00.000Z",
      "2027-01-11T00:00:00.000Z",
      "2027-01-18T00:00:00.000Z",
    ]);
    expect(cycles.map((row) => row.status)).toEqual([
      "current",
      "upcoming",
      "upcoming",
    ]);
  });

  test("a cycle starts in the future: never now or earlier", async () => {
    const { workspace, team } = await setup();
    const now = at("2027-01-06T09:00:00Z");
    const plan = (startsAt: Date) =>
      createCycle(
        db,
        {
          workspaceId: workspace.id,
          teamId: team.id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 7 * DAY),
        },
        now
      );
    await expectORPCError(plan(at("2027-01-06T00:00:00Z")), "BAD_REQUEST");
    await expectORPCError(plan(now), "BAD_REQUEST");
    const tomorrow = await plan(at("2027-01-07T00:00:00Z"));

    // Moving a start back to today is refused too; renaming isn't.
    await expectORPCError(
      updateCycle(
        db,
        {
          workspaceId: workspace.id,
          cycleId: tomorrow.id,
          startsAt: at("2027-01-06T00:00:00Z"),
        },
        now
      ),
      "BAD_REQUEST"
    );
    const renamed = await updateCycle(
      db,
      { workspaceId: workspace.id, cycleId: tomorrow.id, name: "Launch" },
      at("2027-01-08T00:00:00Z")
    );
    expect(renamed.name).toBe("Launch");

    // Turning cycles on with a first day that's already begun is refused.
    await expectORPCError(
      updateCycleSettings(
        db,
        {
          workspaceId: workspace.id,
          teamId: team.id,
          cyclesEnabled: true,
          firstCycleStartsAt: at("2027-01-06T00:00:00Z"),
        },
        now
      ),
      "BAD_REQUEST"
    );
  });

  test("without a first day, the first cycle starts at the next midnight", async () => {
    const { workspace, team } = await setup();
    const now = at("2027-01-06T09:30:00Z");
    await updateCycleSettings(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: true,
        cycleDurationWeeks: 1,
        upcomingCycleCount: 1,
      },
      now
    );
    const cycles = await listCycles(db, workspace.id, team.id, now);
    expect(cycles.map((row) => row.startsAt.toISOString())).toEqual([
      "2027-01-07T00:00:00.000Z",
      "2027-01-14T00:00:00.000Z",
    ]);
  });

  test("cycles start at midnight in the team's time zone", async () => {
    const { workspace, team } = await setup();
    // 15:00 in India on 6 January.
    const now = at("2027-01-06T09:30:00Z");
    await updateCycleSettings(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: true,
        cycleDurationWeeks: 1,
        upcomingCycleCount: 1,
        timeZone: "Asia/Kolkata",
      },
      now
    );
    const cycles = await listCycles(db, workspace.id, team.id, now);
    expect(cycles.map((row) => row.startsAt.toISOString())).toEqual([
      "2027-01-06T18:30:00.000Z",
      "2027-01-13T18:30:00.000Z",
    ]);
  });

  test("across daylight saving, cycles still change over at midnight", async () => {
    const { workspace, team } = await setup();
    await updateCycleSettings(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: true,
        cycleDurationWeeks: 2,
        upcomingCycleCount: 1,
        timeZone: "America/New_York",
        // Midnight on 1 March in New York; clocks go forward on 14 March.
        firstCycleStartsAt: at("2027-03-01T05:00:00Z"),
      },
      PLANNED
    );
    const cycles = await listCycles(db, workspace.id, team.id, PLANNED);
    expect(cycles.map((row) => row.startsAt.toISOString())).toEqual([
      "2027-03-01T05:00:00.000Z",
      "2027-03-15T04:00:00.000Z",
    ]);
  });

  test("an issue only joins an open cycle of its own team", async () => {
    const { owner, workspace, team, issue } = await setup();
    const other = await createTeam(db, {
      workspaceId: workspace.id,
      key: "DES",
      name: "Design",
    });
    const theirs = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: other.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-18T00:00:00Z"),
      },
      PLANNED
    );
    const ours = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-18T00:00:00Z"),
      },
      PLANNED
    );
    const created = await issue("Plan the sprint");

    await expectORPCError(
      updateIssue(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: created.id,
        cycleId: theirs.id,
      }),
      "BAD_REQUEST"
    );

    const updated = await updateIssue(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: created.id,
      cycleId: ours.id,
    });
    expect(updated.cycleId).toBe(ours.id);
    const activity = await listIssueActivity(db, workspace.id, created.id);
    expect(activity.at(-1)?.type).toBe("cycle_changed");

    const inCycle = await listIssues(db, {
      workspaceId: workspace.id,
      cycleId: ours.id,
    });
    expect(inCycle.map((row) => row.id)).toEqual([created.id]);
    const noCycle = await listIssues(db, {
      workspaceId: workspace.id,
      cycleId: null,
    });
    expect(noCycle).toHaveLength(0);
  });

  test("rollover moves unfinished issues to the next cycle and closes the old one", async () => {
    const { workspace, team, state, issue } = await setup();
    const current = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-18T00:00:00Z"),
      },
      PLANNED
    );
    const next = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-18T00:00:00Z"),
        endsAt: at("2027-02-01T00:00:00Z"),
      },
      PLANNED
    );
    const done = await issue("Shipped", {
      cycleId: current.id,
      stateId: state("Done").id,
    });
    const canceled = await issue("Dropped", {
      cycleId: current.id,
      stateId: state("Canceled").id,
    });
    const started = await issue("Halfway", {
      cycleId: current.id,
      stateId: state("In Progress").id,
    });
    const todo = await issue("Not started", {
      cycleId: current.id,
      stateId: state("Todo").id,
    });

    // Nothing happens before the cycle ends.
    expect(await rolloverDueCycles(db, at("2027-01-17T23:59:00Z"))).toEqual([]);

    const results = await rolloverDueCycles(db, at("2027-01-18T00:01:00Z"));
    expect(results).toHaveLength(1);
    expect(new Set(results[0]?.issueIds)).toEqual(
      new Set([started.id, todo.id])
    );

    const stayed = await listIssues(db, {
      workspaceId: workspace.id,
      cycleId: current.id,
    });
    expect(new Set(stayed.map((row) => row.id))).toEqual(
      new Set([done.id, canceled.id])
    );
    const moved = await listIssues(db, {
      workspaceId: workspace.id,
      cycleId: next.id,
    });
    expect(new Set(moved.map((row) => row.id))).toEqual(
      new Set([started.id, todo.id])
    );

    const cycles = await listCycles(
      db,
      workspace.id,
      team.id,
      at("2027-01-18T00:01:00Z")
    );
    const closed = cycles.find((row) => row.id === current.id);
    expect(closed?.status).toBe("completed");
    expect(closed?.rolledOverCount).toBe(2);
    expect(closed?.completedCount).toBe(1);

    const activity = await listIssueActivity(db, workspace.id, todo.id);
    const last = activity.at(-1);
    expect(last?.type).toBe("cycle_changed");
    expect(last?.actor?.id ?? null).toBeNull();
    expect(last?.data).toEqual({
      from: current.id,
      to: next.id,
      rollover: true,
    });

    // Running again finds nothing left to close.
    expect(await rolloverDueCycles(db, at("2027-01-18T00:02:00Z"))).toEqual([]);
  });

  test("with cycles on, rollover plans the next cycle on the same weekday", async () => {
    const { workspace, team, issue } = await setup();
    await updateCycleSettings(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: true,
        cycleDurationWeeks: 2,
        upcomingCycleCount: 0,
        firstCycleStartsAt: at("2027-01-04T00:00:00Z"),
      },
      PLANNED
    );
    const [only] = await listCycles(db, workspace.id, team.id);
    if (!only) {
      throw new Error("Expected a planned cycle");
    }
    const open = await issue("Carry me over", { cycleId: only.id });

    // The server was down for a while: three days late.
    const late = at("2027-01-21T10:00:00Z");
    const publish = recordingPublish();
    await runScheduledJobs(
      db,
      publish.publish,
      { mailer: createMemoryMailer(), appUrl: "http://localhost:3001" },
      late
    );

    const cycles = await listCycles(db, workspace.id, team.id, late);
    expect(cycles).toHaveLength(2);
    const [, replacement] = cycles;
    expect(replacement?.startsAt.toISOString()).toBe(
      "2027-01-18T00:00:00.000Z"
    );
    expect(replacement?.endsAt.getTime()).toBe(
      at("2027-01-18T00:00:00Z").getTime() + 14 * DAY
    );
    expect(replacement?.status).toBe("current");

    const moved = await listIssues(db, {
      workspaceId: workspace.id,
      cycleId: replacement?.id,
    });
    expect(moved.map((row) => row.id)).toEqual([open.id]);
    expect(
      publish.events.some(
        (entry) =>
          entry.event.entity === "issue" &&
          entry.event.id === open.id &&
          entry.event.actorId === null
      )
    ).toBe(true);
  });

  test("with cycles off and nothing planned, unfinished issues leave the cycle", async () => {
    const { workspace, team, issue } = await setup();
    const lone = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-11T00:00:00Z"),
      },
      PLANNED
    );
    const open = await issue("Loose end", { cycleId: lone.id });
    await rolloverDueCycles(db, at("2027-01-12T00:00:00Z"));
    const after = await listIssues(db, {
      workspaceId: workspace.id,
      cycleId: null,
    });
    expect(after.map((row) => row.id)).toEqual([open.id]);
  });

  test("a completed cycle takes no new issues and can't be deleted", async () => {
    const { owner, workspace, team, issue } = await setup();
    const past = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-11T00:00:00Z"),
      },
      PLANNED
    );
    await rolloverDueCycles(db, at("2027-01-12T00:00:00Z"));
    const created = await issue("Late addition");
    await expectORPCError(
      updateIssue(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: created.id,
        cycleId: past.id,
      }),
      "BAD_REQUEST"
    );
    await expectORPCError(
      deleteCycle(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        cycleId: past.id,
      }),
      "BAD_REQUEST"
    );
  });

  test("deleting a cycle takes its issues out and logs it", async () => {
    const { owner, workspace, team, issue } = await setup();
    const planned = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-11T00:00:00Z"),
      },
      PLANNED
    );
    const created = await issue("In a doomed cycle", { cycleId: planned.id });
    await deleteCycle(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      cycleId: planned.id,
    });
    const activity = await listIssueActivity(db, workspace.id, created.id);
    expect(activity.at(-1)?.type).toBe("cycle_changed");
    expect(await listCycles(db, workspace.id, team.id)).toHaveLength(0);
  });

  test("non-members can't see or change another workspace's cycles", async () => {
    const { workspace, team } = await setup();
    const outsider = await createUser("Outsider");
    const planned = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: at("2027-01-04T00:00:00Z"),
        endsAt: at("2027-01-11T00:00:00Z"),
      },
      PLANNED
    );
    await expectORPCError(
      call(
        appRouter.cycles.list,
        { workspaceId: workspace.id, teamId: team.id },
        { context: contextFor(outsider) }
      ),
      "NOT_FOUND"
    );
    await expectORPCError(
      call(
        appRouter.cycles.delete,
        { workspaceId: workspace.id, cycleId: planned.id },
        { context: contextFor(outsider) }
      ),
      "NOT_FOUND"
    );

    // A member of their own workspace can't reach it by id either.
    const theirWorkspace = await createWorkspace(outsider.id, "Other");
    await expectORPCError(
      call(
        appRouter.cycles.get,
        { workspaceId: theirWorkspace.id, cycleId: planned.id },
        { context: contextFor(outsider) }
      ),
      "NOT_FOUND"
    );
  });

  test("the settings procedure plans cycles and tells open tabs", async () => {
    const { owner, workspace, team } = await setup();
    const publish = recordingPublish();
    const updated = await call(
      appRouter.teams.updateCycleSettings,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        cyclesEnabled: true,
        cycleDurationWeeks: 2,
        upcomingCycleCount: 1,
      },
      { context: contextFor(owner, publish.publish) }
    );
    expect(updated.cyclesEnabled).toBe(true);
    const cycles = await listCycles(db, workspace.id, team.id);
    expect(cycles).toHaveLength(2);
    expect(
      publish.events.filter((entry) => entry.event.entity === "cycle")
    ).toHaveLength(2);
  });
});
