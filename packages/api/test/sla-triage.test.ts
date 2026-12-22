import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { user } from "@track0/db/schema/auth";
import {
  auditLog,
  comment as issueComment,
  issueEvent,
  issue as issueTable,
} from "@track0/db/schema/tracker";
import { and, eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import { createAgent } from "../src/services/agents";
import { createIssue, updateIssue } from "../src/services/issues";
import {
  listNotifications,
  processIssueEvents,
} from "../src/services/notifications";
import {
  flagSlaDeadlines,
  slaFieldsFor,
  slaHoursFor,
  slaStatus,
} from "../src/services/sla";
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

const HOUR = 60 * 60 * 1000;

async function setup() {
  const owner = await createUser("Olive Owner");
  const workspace = await createWorkspace(owner.id);
  const member = await createUser("Max Member");
  await addMember(workspace.id, member.id);
  const guest = await createUser("Gail Guest");
  await addMember(workspace.id, guest.id, "guest");
  const W = { workspaceId: workspace.id };
  const eng = await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
  const as = {
    owner: { context: contextFor(owner) },
    member: { context: contextFor(member) },
    guest: { context: contextFor(guest) },
  };
  await call(
    appRouter.teams.addMember,
    { ...W, teamId: eng.id, userId: guest.id },
    as.owner
  );
  const states = await call(
    appRouter.teams.states,
    { ...W, teamId: eng.id },
    as.owner
  );
  const stateOf = (category: string) =>
    states.find((state) => state.category === category)?.id ?? "";
  return { owner, member, guest, W, eng, as, stateOf };
}

const caught = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof ORPCError ? error.code : error)
  );

describe("SLA rules", () => {
  test("hours by priority, none for no priority", () => {
    const policy = { "1": 4, "2": 24, "3": null };
    expect(slaHoursFor(policy, 1)).toBe(4);
    expect(slaHoursFor(policy, 2)).toBe(24);
    expect(slaHoursFor(policy, 3)).toBeNull();
    expect(slaHoursFor(policy, 4)).toBeNull();
    expect(slaHoursFor(policy, 0)).toBeNull();
  });

  test("a new priority moves the deadline but keeps the clock's start", () => {
    const start = new Date("2026-12-01T00:00:00Z");
    const now = new Date("2026-12-01T02:00:00Z");
    const policy = { "1": 4, "2": 24 };
    const urgent = slaFieldsFor(policy, 1, { slaStartedAt: null }, start);
    expect(urgent.slaDueAt?.toISOString()).toBe("2026-12-01T04:00:00.000Z");
    const high = slaFieldsFor(policy, 2, urgent, now);
    expect(high.slaStartedAt).toEqual(start);
    expect(high.slaDueAt?.toISOString()).toBe("2026-12-02T00:00:00.000Z");
    expect(slaFieldsFor(policy, 3, high, now).slaDueAt).toBeNull();
  });

  test("status: on track, at risk after 75%, breached, met, missed", () => {
    const base = {
      slaStartedAt: new Date("2026-12-01T00:00:00Z"),
      slaDueAt: new Date("2026-12-01T04:00:00Z"),
      completedAt: null,
      canceledAt: null,
    };
    const at = (iso: string) => new Date(`2026-12-01T${iso}Z`);
    expect(slaStatus(base, at("02:00:00"))).toBe("on_track");
    expect(slaStatus(base, at("03:00:00"))).toBe("at_risk");
    expect(slaStatus(base, at("04:00:00"))).toBe("breached");
    expect(
      slaStatus({ ...base, completedAt: at("03:59:00") }, at("09:00:00"))
    ).toBe("met");
    expect(
      slaStatus({ ...base, completedAt: at("05:00:00") }, at("09:00:00"))
    ).toBe("missed");
    expect(
      slaStatus({ ...base, canceledAt: at("01:00:00") }, at("09:00:00"))
    ).toBe("none");
    expect(slaStatus({ ...base, slaDueAt: null }, at("09:00:00"))).toBe("none");
  });
});

describe("SLA deadlines on issues", () => {
  test("set on create, moved by priority, recomputed by a new policy", async () => {
    const { W, eng, owner, as, stateOf } = await setup();
    await call(
      appRouter.teams.updateProcess,
      { ...W, teamId: eng.id, slaHours: { "1": 4, "2": 48 } },
      as.owner
    );
    const before = Date.now();
    const urgent = await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Checkout is down",
      priority: 1,
    });
    expect(urgent.slaStatus).toBe("on_track");
    const due = urgent.slaDueAt?.getTime() ?? 0;
    expect(due - before).toBeGreaterThanOrEqual(4 * HOUR - 1000);
    expect(due - before).toBeLessThan(4 * HOUR + 5000);

    const low = await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Typo",
      priority: 4,
    });
    expect(low.slaDueAt).toBeNull();
    expect(low.slaStatus).toBe("none");

    const high = await updateIssue(db, {
      ...W,
      issueId: urgent.id,
      actorId: owner.id,
      priority: 2,
    });
    expect(high.slaStartedAt).toEqual(urgent.slaStartedAt);
    expect(
      (high.slaDueAt?.getTime() ?? 0) - (urgent.slaStartedAt?.getTime() ?? 0)
    ).toBe(48 * HOUR);

    // A done issue keeps its deadline when the policy changes; open ones move.
    const done = await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Shipped",
      priority: 1,
      stateId: stateOf("started"),
    });
    await updateIssue(db, {
      ...W,
      issueId: done.id,
      actorId: owner.id,
      stateId: stateOf("completed"),
    });
    await call(
      appRouter.teams.updateProcess,
      { ...W, teamId: eng.id, slaHours: { "1": 2, "2": 8, "4": 72 } },
      as.owner
    );
    const rows = await db
      .select()
      .from(issueTable)
      .where(eq(issueTable.teamId, eng.id));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const startOf = (id: string) => byId.get(id)?.slaStartedAt?.getTime() ?? 0;
    expect(
      (byId.get(urgent.id)?.slaDueAt?.getTime() ?? 0) - startOf(urgent.id)
    ).toBe(8 * HOUR);
    expect((byId.get(low.id)?.slaDueAt?.getTime() ?? 0) - startOf(low.id)).toBe(
      72 * HOUR
    );
    expect(byId.get(done.id)?.slaDueAt).toEqual(done.slaDueAt);

    const audits = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.workspaceId, W.workspaceId));
    expect(
      audits.filter((row) => row.action === "team.sla_changed")
    ).toHaveLength(2);
  });

  test("the job warns at 75% and flags a breach, once each, and notifies followers", async () => {
    const { W, eng, owner, member, as } = await setup();
    await call(
      appRouter.teams.updateProcess,
      { ...W, teamId: eng.id, slaHours: { "1": 4 } },
      as.owner
    );
    const created = await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Payments failing",
      priority: 1,
      assigneeId: member.id,
    });
    await processIssueEvents(db);
    const start = created.slaStartedAt ?? new Date();
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);

    expect((await flagSlaDeadlines(db, at(2))).atRisk).toHaveLength(0);
    const warned = await flagSlaDeadlines(db, at(3.1));
    expect(warned.atRisk.map((row) => row.id)).toEqual([created.id]);
    expect((await flagSlaDeadlines(db, at(3.5))).atRisk).toHaveLength(0);
    const breached = await flagSlaDeadlines(db, at(4.2));
    expect(breached.breached.map((row) => row.id)).toEqual([created.id]);
    expect((await flagSlaDeadlines(db, at(5))).breached).toHaveLength(0);

    const events = await db
      .select({ type: issueEvent.type, actorId: issueEvent.actorId })
      .from(issueEvent)
      .where(eq(issueEvent.issueId, created.id));
    expect(events.map((event) => event.type).sort()).toEqual(
      ["created", "sla_at_risk", "sla_breached"].sort()
    );
    expect(
      events.find((event) => event.type === "sla_breached")?.actorId
    ).toBeNull();

    await processIssueEvents(db);
    const inbox = await listNotifications(db, { ...W, userId: member.id });
    expect(inbox.map((row) => row.summary)).toEqual(
      expect.arrayContaining([
        "Its SLA deadline is close",
        "It missed its SLA deadline",
      ])
    );

    // Finished issues are left alone.
    const other = await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Done in time",
      priority: 1,
    });
    await db
      .update(issueTable)
      .set({ completedAt: new Date() })
      .where(eq(issueTable.id, other.id));
    expect((await flagSlaDeadlines(db, at(48))).breached).toHaveLength(0);
  });

  test("sla: in queries", async () => {
    const { W, eng, owner, as } = await setup();
    await call(
      appRouter.teams.updateProcess,
      { ...W, teamId: eng.id, slaHours: { "1": 4, "2": 24 } },
      as.owner
    );
    const late = await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Late",
      priority: 1,
    });
    await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Fine",
      priority: 2,
    });
    await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "No deadline",
    });
    await db
      .update(issueTable)
      .set({
        slaStartedAt: new Date(Date.now() - 5 * HOUR),
        slaDueAt: new Date(Date.now() - HOUR),
      })
      .where(eq(issueTable.id, late.id));
    const titles = async (query: string) =>
      (await call(appRouter.issues.list, { ...W, query }, as.owner))
        .map((row) => row.title)
        .sort();
    expect(await titles("sla:breached")).toEqual(["Late"]);
    expect(await titles("sla:on-track")).toEqual(["Fine"]);
    expect(await titles("sla:none")).toEqual(["No deadline"]);
    expect(await titles("sla:breached,on_track")).toEqual(["Fine", "Late"]);
    const error = await call(
      appRouter.issues.list,
      { ...W, query: "sla:broken" },
      as.owner
    ).catch((thrown: unknown) => thrown);
    expect(error instanceof ORPCError && error.message).toContain("breached");
  });
});

describe("triage", () => {
  test("who lands in triage, and team views leave it out", async () => {
    const { W, eng, owner, guest, as, stateOf } = await setup();
    const create = (
      context: typeof as.owner,
      title: string,
      stateId?: string
    ) =>
      call(
        appRouter.issues.create,
        { ...W, teamId: eng.id, title, stateId },
        context
      );

    // Only owners and admins change team process.
    expect(
      await caught(
        call(
          appRouter.teams.updateProcess,
          { ...W, teamId: eng.id, triageEnabled: true },
          as.member
        )
      )
    ).toBe("FORBIDDEN");

    // Off: nothing goes to triage.
    expect((await create(as.owner, "Before")).inTriage).toBe(false);

    await call(
      appRouter.teams.updateProcess,
      { ...W, teamId: eng.id, triageEnabled: true },
      as.owner
    );
    expect((await create(as.owner, "No state chosen")).inTriage).toBe(true);
    expect(
      (await create(as.owner, "Chosen state", stateOf("unstarted"))).inTriage
    ).toBe(false);
    expect(
      (await create(as.guest, "Guest with a state", stateOf("unstarted")))
        .inTriage
    ).toBe(true);
    const agent = await createAgent(db, {
      ...W,
      actorId: owner.id,
      name: "Bot",
    });
    const [agentUser] = await db
      .select()
      .from(user)
      .where(eq(user.id, agent.id));
    const asAgent = { context: contextFor(agentUser ?? null) };
    expect(
      (await create(asAgent, "Agent report", stateOf("unstarted"))).inTriage
    ).toBe(true);

    const all = await call(
      appRouter.issues.list,
      { ...W, teamId: eng.id },
      as.owner
    );
    expect(all).toHaveLength(5);
    const teamView = await call(
      appRouter.issues.list,
      { ...W, teamId: eng.id, excludeTriage: true },
      as.owner
    );
    expect(teamView.map((row) => row.title).sort()).toEqual([
      "Before",
      "Chosen state",
    ]);
    const query = await call(
      appRouter.issues.list,
      { ...W, query: "is:triage" },
      as.owner
    );
    expect(query).toHaveLength(3);

    const queue = await call(
      appRouter.triage.list,
      { ...W, teamId: eng.id },
      as.owner
    );
    expect(queue.map((row) => row.title)).toEqual([
      "No state chosen",
      "Guest with a state",
      "Agent report",
    ]);
    expect(await call(appRouter.triage.counts, W, as.owner)).toEqual({
      [eng.id]: 3,
    });

    // Guests file into triage but don't work it.
    expect(
      await caught(
        call(appRouter.triage.list, { ...W, teamId: eng.id }, as.guest)
      )
    ).toBe("FORBIDDEN");
    expect(await call(appRouter.triage.counts, W, as.guest)).toEqual({});
    expect(guest.id).toBeTruthy();
  });

  test("accept, decline, snooze, and leaving triage by any state change", async () => {
    const { W, eng, owner, member, as, stateOf } = await setup();
    await call(
      appRouter.teams.updateProcess,
      { ...W, teamId: eng.id, triageEnabled: true },
      as.owner
    );
    const file = (title: string) =>
      call(appRouter.issues.create, { ...W, teamId: eng.id, title }, as.member);
    const a = await file("Accept me");
    const b = await file("Decline me");
    const c = await file("Snooze me");
    const d = await file("Move me");

    const accepted = await call(
      appRouter.triage.accept,
      {
        ...W,
        issueId: a.id,
        stateId: stateOf("unstarted"),
        priority: 2,
        assigneeId: member.id,
      },
      as.owner
    );
    expect(accepted).toMatchObject({
      inTriage: false,
      stateCategory: "unstarted",
      priority: 2,
      assigneeId: member.id,
    });

    const declined = await call(
      appRouter.triage.decline,
      { ...W, issueId: b.id, reason: "Works as intended" },
      as.owner
    );
    expect(declined).toMatchObject({
      inTriage: false,
      stateCategory: "canceled",
    });
    const [comment] = await db
      .select()
      .from(issueComment)
      .where(eq(issueComment.issueId, b.id));
    expect(comment?.body).toBe("Declined in triage: Works as intended");

    const tomorrow = new Date(Date.now() + 24 * HOUR);
    await call(
      appRouter.triage.snooze,
      { ...W, issueId: c.id, until: tomorrow },
      as.owner
    );
    let queue = await call(
      appRouter.triage.list,
      { ...W, teamId: eng.id },
      as.owner
    );
    expect(queue.map((row) => row.title)).toEqual(["Move me"]);
    queue = await call(
      appRouter.triage.list,
      { ...W, teamId: eng.id, includeSnoozed: true },
      as.owner
    );
    expect(queue.map((row) => row.title)).toEqual(["Move me", "Snooze me"]);
    expect(
      await caught(
        call(
          appRouter.triage.snooze,
          { ...W, issueId: c.id, until: new Date(Date.now() - HOUR) },
          as.owner
        )
      )
    ).toBe("BAD_REQUEST");

    await call(
      appRouter.issues.update,
      { ...W, issueId: d.id, stateId: stateOf("started") },
      as.member
    );
    queue = await call(
      appRouter.triage.list,
      { ...W, teamId: eng.id, includeSnoozed: true },
      as.owner
    );
    expect(queue.map((row) => row.title)).toEqual(["Snooze me"]);
    expect(
      await caught(
        call(appRouter.triage.accept, { ...W, issueId: d.id }, as.owner)
      )
    ).toBe("BAD_REQUEST");

    const events = await db
      .select({ type: issueEvent.type })
      .from(issueEvent)
      .where(and(eq(issueEvent.workspaceId, W.workspaceId)));
    const types = events.map((event) => event.type);
    expect(types).toEqual(
      expect.arrayContaining([
        "triage_accepted",
        "triage_declined",
        "triage_snoozed",
      ])
    );

    // Turning triage off lets the rest through.
    await call(
      appRouter.teams.updateProcess,
      { ...W, teamId: eng.id, triageEnabled: false },
      as.owner
    );
    const [snoozed] = await db
      .select()
      .from(issueTable)
      .where(eq(issueTable.id, c.id));
    expect(snoozed).toMatchObject({ inTriage: false, snoozedUntil: null });
    expect(owner.id).toBeTruthy();
  });
});
