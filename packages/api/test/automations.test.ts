import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { InferRouterInputs } from "@orpc/server";
import { call, ORPCError } from "@orpc/server";
import { member } from "@track0/db/schema/auth";
import {
  auditLog,
  automation,
  comment,
  issueEvent,
  issue as issueTable,
} from "@track0/db/schema/tracker";
import { and, eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import {
  processAutomationEvents,
  processStaleAutomations,
  triggerMatches,
} from "../src/services/automations";
import {
  createIssue,
  getIssueById,
  setIssueLabels,
  updateIssue,
} from "../src/services/issues";
import { createLabel } from "../src/services/labels";
import {
  listNotifications,
  processIssueEvents,
} from "../src/services/notifications";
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

const DAY = 24 * 60 * 60 * 1000;

type CreateInput = InferRouterInputs<typeof appRouter>["automations"]["create"];

async function setup() {
  const owner = await createUser("Olive Owner");
  const workspace = await createWorkspace(owner.id);
  const oncall = await createUser("Oscar Oncall");
  await addMember(workspace.id, oncall.id);
  const W = { workspaceId: workspace.id };
  const eng = await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
  const ops = await createTeam(db, { ...W, key: "OPS", name: "Ops" });
  const bug = await createLabel(db, { ...W, name: "bug", color: "#e5484d" });
  const as = {
    owner: { context: contextFor(owner) },
    oncall: { context: contextFor(oncall) },
  };
  const rule = (input: Partial<CreateInput> & Pick<CreateInput, "actions">) =>
    call(
      appRouter.automations.create,
      { ...W, name: "Rule", trigger: "issue_created", ...input },
      as.owner
    );
  const file = (title: string, extra: Record<string, unknown> = {}) =>
    createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title,
      ...extra,
    });
  return { owner, oncall, W, eng, ops, bug, as, rule, file };
}

const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => (error instanceof ORPCError ? error.code : error)
  );

describe("trigger matching", () => {
  const rule = (
    trigger: CreateInput["trigger"],
    triggerConfig: CreateInput["triggerConfig"] = {}
  ) => ({ trigger, triggerConfig });
  test("each trigger and its settings", () => {
    expect(
      triggerMatches(rule("issue_created"), { type: "created", data: {} })
    ).toBe(true);
    expect(
      triggerMatches(rule("issue_created"), { type: "imported", data: {} })
    ).toBe(false);
    const done = {
      type: "state_changed",
      data: { to: "s1" },
      toCategory: "completed",
    };
    expect(triggerMatches(rule("status_changed"), done)).toBe(true);
    expect(
      triggerMatches(rule("status_changed", { category: "completed" }), done)
    ).toBe(true);
    expect(
      triggerMatches(rule("status_changed", { category: "started" }), done)
    ).toBe(false);
    expect(
      triggerMatches(rule("priority_changed", { priority: 1 }), {
        type: "priority_changed",
        data: { to: 1 },
      })
    ).toBe(true);
    expect(
      triggerMatches(rule("priority_changed", { priority: 1 }), {
        type: "priority_changed",
        data: { to: 2 },
      })
    ).toBe(false);
    expect(
      triggerMatches(rule("label_added", { labelId: "b" }), {
        type: "labels_changed",
        data: { added: ["a", "b"], removed: [] },
      })
    ).toBe(true);
    expect(
      triggerMatches(rule("label_added", { labelId: "b" }), {
        type: "labels_changed",
        data: { added: [], removed: ["b"] },
      })
    ).toBe(false);
    expect(
      triggerMatches(rule("assignee_changed", { assignee: "none" }), {
        type: "assignee_changed",
        data: { to: null },
      })
    ).toBe(true);
    expect(
      triggerMatches(rule("assignee_changed", { assignee: "none" }), {
        type: "assignee_changed",
        data: { to: "u" },
      })
    ).toBe(false);
    expect(
      triggerMatches(rule("commented"), { type: "commented", data: {} })
    ).toBe(true);
    expect(
      triggerMatches(rule("stale", { days: 3 }), { type: "created", data: {} })
    ).toBe(false);
  });
});

describe("running automations", () => {
  test("a matching new issue is assigned, labeled and commented on, as track0", async () => {
    const { W, oncall, bug, rule, file, owner } = await setup();
    const created = await rule({
      name: "Urgent goes to on-call",
      condition: "priority:urgent",
      actions: [
        { type: "assign", userId: oncall.id },
        { type: "add_label", labelId: bug.id },
        { type: "comment", body: "Paged the on-call engineer." },
      ],
    });
    const urgent = await file("Site is down", { priority: 1 });
    const minor = await file("Typo in footer", { priority: 4 });
    const touched = await processAutomationEvents(db);
    expect(touched.map((row) => row.issueId)).toEqual([urgent.id]);

    const after = await getIssueById(db, W.workspaceId, urgent.id);
    expect(after.assigneeId).toBe(oncall.id);
    expect(after.labelIds).toEqual([bug.id]);
    const [posted] = await db
      .select()
      .from(comment)
      .where(eq(comment.issueId, urgent.id));
    expect(posted).toMatchObject({
      authorId: null,
      automationId: created.id,
      body: "Paged the on-call engineer.",
    });
    const untouched = await getIssueById(db, W.workspaceId, minor.id);
    expect(untouched.assigneeId).toBeNull();

    const events = await db
      .select({
        type: issueEvent.type,
        actorId: issueEvent.actorId,
        data: issueEvent.data,
      })
      .from(issueEvent)
      .where(eq(issueEvent.issueId, urgent.id));
    const byAutomation = events.filter(
      (event) => event.data.automationId === created.id
    );
    expect(byAutomation.map((event) => event.type).sort()).toEqual([
      "assignee_changed",
      "commented",
      "labels_changed",
    ]);
    expect(byAutomation.every((event) => event.actorId === null)).toBe(true);

    const runs = await call(
      appRouter.automations.runs,
      { ...W, automationId: created.id },
      { context: contextFor(owner) }
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      ok: true,
      identifier: "ENG-1",
      message: "assigned, added a label, commented",
    });

    // The on-call person hears about it, from the automation.
    await processIssueEvents(db);
    const inbox = await listNotifications(db, { ...W, userId: oncall.id });
    expect(inbox.map((row) => row.summary)).toContain(
      "Automation “Urgent goes to on-call” assigned you"
    );
  });

  test("changes automations make don't start other automations", async () => {
    const { W, bug, rule, file, owner } = await setup();
    const raise = await rule({
      name: "Bugs are high",
      trigger: "label_added",
      triggerConfig: { labelId: bug.id },
      actions: [{ type: "set_priority", priority: 2 }],
    });
    const relabel = await rule({
      name: "High gets bug",
      trigger: "priority_changed",
      actions: [{ type: "add_label", labelId: bug.id }],
    });
    const target = await file("Crash on save");
    await processAutomationEvents(db);
    await setIssueLabels(db, {
      ...W,
      issueId: target.id,
      actorId: owner.id,
      labelIds: [bug.id],
    });
    await processAutomationEvents(db);
    await processAutomationEvents(db);
    const counts = await db
      .select({ id: automation.id, runs: automation.runCount })
      .from(automation);
    const runsOf = (id: string) => counts.find((row) => row.id === id)?.runs;
    expect(runsOf(raise.id)).toBe(1);
    expect(runsOf(relabel.id)).toBe(0);
    expect((await getIssueById(db, W.workspaceId, target.id)).priority).toBe(2);
  });

  test("team scope, status triggers, and a failure that's logged", async () => {
    const { W, eng, ops, oncall, rule, owner, as } = await setup();
    const states = await call(
      appRouter.teams.states,
      { ...W, teamId: eng.id },
      as.owner
    );
    const done =
      states.find((state) => state.category === "completed")?.id ?? "";
    const opsStates = await call(
      appRouter.teams.states,
      { ...W, teamId: ops.id },
      as.owner
    );
    const opsDone =
      opsStates.find((state) => state.category === "completed")?.id ?? "";
    const thanks = await rule({
      name: "Thank on done",
      teamId: eng.id,
      trigger: "status_changed",
      triggerConfig: { category: "completed" },
      actions: [{ type: "comment", body: "Shipped, thanks!" }],
    });
    const handOff = await rule({
      name: "Hand off",
      actions: [{ type: "assign", userId: oncall.id }],
    });
    // The person leaves before the next issue comes in.
    await db
      .delete(member)
      .where(
        and(
          eq(member.organizationId, W.workspaceId),
          eq(member.userId, oncall.id)
        )
      );

    const mine = await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "Eng work",
    });
    const theirs = await createIssue(db, {
      ...W,
      teamId: ops.id,
      actorId: owner.id,
      title: "Ops work",
    });
    await processAutomationEvents(db);
    await updateIssue(db, {
      ...W,
      issueId: mine.id,
      actorId: owner.id,
      stateId: done,
    });
    await updateIssue(db, {
      ...W,
      issueId: theirs.id,
      actorId: owner.id,
      stateId: opsDone,
    });
    await processAutomationEvents(db);

    const comments = await db
      .select({ issueId: comment.issueId })
      .from(comment);
    expect(comments.map((row) => row.issueId)).toEqual([mine.id]);
    expect(thanks.id).toBeTruthy();

    const runs = await call(
      appRouter.automations.runs,
      { ...W, automationId: handOff.id },
      as.owner
    );
    expect(runs).toHaveLength(2);
    expect(runs.every((run) => !run.ok)).toBe(true);
    expect(runs[0]?.message).toContain("failed:");
    const listed = await call(appRouter.automations.list, W, as.owner);
    expect(listed.find((row) => row.id === handOff.id)?.failedRecently).toBe(2);
  });

  test("stale issues get one run until they change again", async () => {
    const { W, rule, file, bug } = await setup();
    await rule({
      name: "Nudge stale bugs",
      trigger: "stale",
      triggerConfig: { days: 7 },
      condition: "label:bug",
      actions: [{ type: "comment", body: "Is this still happening?" }],
    });
    const old = await file("Old bug");
    const oldUnlabeled = await file("Old idea");
    const fresh = await file("New bug");
    await setIssueLabels(db, {
      ...W,
      issueId: old.id,
      actorId: null,
      labelIds: [bug.id],
    });
    await setIssueLabels(db, {
      ...W,
      issueId: fresh.id,
      actorId: null,
      labelIds: [bug.id],
    });
    const tenDaysAgo = new Date(Date.now() - 10 * DAY);
    await db
      .update(issueTable)
      .set({ updatedAt: tenDaysAgo })
      .where(eq(issueTable.id, old.id));
    await db
      .update(issueTable)
      .set({ updatedAt: tenDaysAgo })
      .where(eq(issueTable.id, oldUnlabeled.id));
    // updatedAt is bumped on every write, so set it with plain SQL above
    // and check it stuck.
    const [check] = await db
      .select({ updatedAt: issueTable.updatedAt })
      .from(issueTable)
      .where(eq(issueTable.id, old.id));
    expect(check?.updatedAt.getTime()).toBeLessThan(Date.now() - 9 * DAY);

    expect(
      (await processStaleAutomations(db)).map((row) => row.issueId)
    ).toEqual([old.id]);
    expect(await processStaleAutomations(db)).toEqual([]);
    const posted = await db.select({ issueId: comment.issueId }).from(comment);
    expect(posted.map((row) => row.issueId)).toEqual([old.id]);
  });
});

describe("managing automations", () => {
  test("checks what it saves, and only owners and admins manage them", async () => {
    const { W, eng, rule, as, bug } = await setup();
    expect(
      await codeOf(
        rule({ condition: "priority:nope", actions: [{ type: "archive" }] })
      )
    ).toBe("BAD_REQUEST");
    expect(
      await codeOf(rule({ trigger: "stale", actions: [{ type: "archive" }] }))
    ).toBe("BAD_REQUEST");
    const states = await call(
      appRouter.teams.states,
      { ...W, teamId: eng.id },
      as.owner
    );
    const stateId = states[0]?.id ?? "";
    expect(
      await codeOf(rule({ actions: [{ type: "set_status", stateId }] }))
    ).toBe("BAD_REQUEST");
    expect(await codeOf(rule({ actions: [] }))).toBe("BAD_REQUEST");
    const ok = await rule({
      teamId: eng.id,
      actions: [{ type: "set_status", stateId }],
    });
    expect(
      await codeOf(
        call(
          appRouter.automations.create,
          {
            ...W,
            name: "Mine",
            trigger: "issue_created",
            actions: [{ type: "archive" }],
          },
          as.oncall
        )
      )
    ).toBe("FORBIDDEN");
    expect(await codeOf(call(appRouter.automations.list, W, as.oncall))).toBe(
      "FORBIDDEN"
    );

    await call(
      appRouter.automations.update,
      { ...W, id: ok.id, enabled: false },
      as.owner
    );
    await call(
      appRouter.automations.update,
      {
        ...W,
        id: ok.id,
        name: "Renamed",
        trigger: "label_added",
        triggerConfig: { labelId: bug.id, days: 4 },
      },
      as.owner
    );
    const [saved] = await db
      .select()
      .from(automation)
      .where(eq(automation.id, ok.id));
    expect(saved).toMatchObject({
      enabled: false,
      name: "Renamed",
      trigger: "label_added",
      triggerConfig: { labelId: bug.id },
    });
    await call(appRouter.automations.delete, { ...W, id: ok.id }, as.owner);
    const actions = (
      await db
        .select({ action: auditLog.action })
        .from(auditLog)
        .where(eq(auditLog.workspaceId, W.workspaceId))
    )
      .map((row) => row.action)
      .filter((action) => action.startsWith("automation."));
    expect(actions.sort()).toEqual([
      "automation.created",
      "automation.deleted",
      "automation.toggled",
      "automation.updated",
    ]);
  });
});
