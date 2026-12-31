import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { member } from "@track0/db/schema/auth";
import { issueEvent, notification } from "@track0/db/schema/tracker";
import { createMailer, createMemoryMailer } from "@track0/email";
import { and, asc, eq, isNull } from "drizzle-orm";

import { runNotificationJob } from "../src/jobs";
import { appRouter } from "../src/routers/index";
import { createComment } from "../src/services/comments";
import { createCycle, rolloverDueCycles } from "../src/services/cycles";
import {
  createIssue,
  listIssueActivity,
  updateIssue,
} from "../src/services/issues";
import {
  listNotifications,
  markNotifications,
  processIssueEvents,
  sendNotificationDigests,
  setSubscribed,
  unreadCount,
  updateNotificationSettings,
} from "../src/services/notifications";
import { createTeam } from "../src/services/teams";
import {
  addMember,
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  recordingPublish,
  truncateAll,
} from "./helpers";

beforeAll(migrateFresh);

/** digest-<user id>-<hash of the notifications it covers> */
const DIGEST_KEY = /^digest-[\w-]+-[0-9a-f]{32}$/u;
beforeEach(truncateAll);

const MINUTE = 60 * 1000;
const appUrl = "http://localhost:3001";

async function setup() {
  const alice = await createUser("Alice");
  const bob = await createUser("Bob");
  const carol = await createUser("Carol");
  const workspace = await createWorkspace(alice.id);
  await addMember(workspace.id, bob.id);
  await addMember(workspace.id, carol.id);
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
  return { alice, bob, carol, workspace, team, state };
}

/** Who got which notifications for an issue, oldest first. */
async function inboxFor(issueId: string) {
  const rows = await db
    .select({ userId: notification.userId, type: notification.type })
    .from(notification)
    .where(eq(notification.issueId, issueId))
    .orderBy(asc(notification.createdAt), asc(notification.userId));
  return rows;
}

async function expectORPCError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect(error instanceof ORPCError ? error.code : null).toBe(code);
}

describe("notifications", () => {
  test("assigning someone tells them, but not the person who did it", async () => {
    const { alice, bob, workspace, team } = await setup();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Fix login",
      assigneeId: bob.id,
    });
    await processIssueEvents(db);
    expect(await inboxFor(created.id)).toEqual([
      { userId: bob.id, type: "assigned" },
    ]);

    // Assigning yourself makes no notification.
    await updateIssue(db, {
      workspaceId: workspace.id,
      actorId: alice.id,
      issueId: created.id,
      assigneeId: alice.id,
    });
    await processIssueEvents(db);
    expect(await inboxFor(created.id)).toHaveLength(1);
  });

  test("comments and status changes reach subscribers, not the actor", async () => {
    const { alice, bob, carol, workspace, team, state } = await setup();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Fix login",
      assigneeId: bob.id,
    });
    await createComment(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      authorId: carol.id,
      body: "I can reproduce it",
    });
    await processIssueEvents(db);
    const afterComment = await inboxFor(created.id);
    expect(
      afterComment
        .filter((row) => row.type === "comment")
        .map((row) => row.userId)
        .sort()
    ).toEqual([alice.id, bob.id].sort());

    // Carol commented, so she now hears about the status change; Bob made it.
    await updateIssue(db, {
      workspaceId: workspace.id,
      actorId: bob.id,
      issueId: created.id,
      stateId: state("Done").id,
    });
    await processIssueEvents(db);
    const statusChanges = (await inboxFor(created.id))
      .filter((row) => row.type === "state_changed")
      .map((row) => row.userId)
      .sort();
    expect(statusChanges).toEqual([alice.id, carol.id].sort());

    const [latest] = await listNotifications(db, {
      workspaceId: workspace.id,
      userId: carol.id,
    });
    expect(latest?.summary).toBe("Bob moved it to Done");
    expect(latest?.identifier).toBe("ENG-1");

    // The comment's event feeds notifications but stays out of the activity feed.
    const activity = await listIssueActivity(db, workspace.id, created.id);
    expect(activity.map((event) => event.type)).not.toContain("commented");
  });

  test("unsubscribing sticks, even after commenting again", async () => {
    const { alice, bob, workspace, team } = await setup();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Fix login",
    });
    await processIssueEvents(db);
    await setSubscribed(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      userId: alice.id,
      subscribed: false,
    });
    await createComment(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      authorId: alice.id,
      body: "Leaving this one",
    });
    await createComment(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      authorId: bob.id,
      body: "Picking it up",
    });
    await processIssueEvents(db);
    expect(await inboxFor(created.id)).toEqual([]);
  });

  test("people who left the workspace and track0's own changes notify nobody", async () => {
    const { alice, bob, workspace, team } = await setup();
    const planned = await createCycle(
      db,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        startsAt: new Date("2027-01-04T00:00:00Z"),
        endsAt: new Date("2027-01-11T00:00:00Z"),
      },
      new Date("2027-01-01T00:00:00Z")
    );
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Fix login",
      assigneeId: bob.id,
      cycleId: planned.id,
    });
    await db
      .delete(member)
      .where(
        and(eq(member.organizationId, workspace.id), eq(member.userId, bob.id))
      );
    await rolloverDueCycles(db, new Date("2027-01-12T00:00:00Z"));
    await processIssueEvents(db);
    expect(await inboxFor(created.id)).toEqual([]);
  });

  test("an event that can't be processed is skipped, not retried forever", async () => {
    const { alice, carol, workspace, team } = await setup();
    const broken = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Assigned to someone who is gone",
    });
    await processIssueEvents(db);
    // As if the assignee's account was deleted before the job ran:
    // subscribing them breaks a foreign key.
    await db.insert(issueEvent).values({
      workspaceId: workspace.id,
      issueId: broken.id,
      actorId: alice.id,
      type: "created",
      data: { assigneeId: "deleted-user" },
    });
    const fine = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Fix login",
      assigneeId: carol.id,
    });
    await processIssueEvents(db);
    expect(await inboxFor(fine.id)).toEqual([
      { userId: carol.id, type: "assigned" },
    ]);
    const waiting = await db
      .select({ id: issueEvent.id })
      .from(issueEvent)
      .where(isNull(issueEvent.processedAt));
    expect(waiting).toEqual([]);
  });

  test("the inbox is personal: counts, marking read and isolation", async () => {
    const { alice, bob, workspace, team } = await setup();
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "One",
      assigneeId: bob.id,
    });
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Two",
      assigneeId: bob.id,
    });
    const publish = recordingPublish();
    await runNotificationJob(db, publish.publish);
    expect(
      publish.events.filter((entry) => entry.event.entity === "notification")
    ).toHaveLength(1);

    expect(
      await unreadCount(db, { workspaceId: workspace.id, userId: bob.id })
    ).toEqual({ count: 2 });
    const bobsInbox = await call(
      appRouter.notifications.list,
      { workspaceId: workspace.id },
      { context: contextFor(bob) }
    );
    expect(bobsInbox).toHaveLength(2);

    // Alice can't mark Bob's notifications.
    const ids = bobsInbox.map((row) => row.id);
    const { count } = await markNotifications(db, {
      workspaceId: workspace.id,
      userId: alice.id,
      notificationIds: ids,
      read: true,
    });
    expect(count).toBe(0);

    await call(
      appRouter.notifications.mark,
      { workspaceId: workspace.id, read: true },
      { context: contextFor(bob) }
    );
    expect(
      await unreadCount(db, { workspaceId: workspace.id, userId: bob.id })
    ).toEqual({ count: 0 });

    const outsider = await createUser("Outsider");
    await expectORPCError(
      call(
        appRouter.notifications.list,
        { workspaceId: workspace.id },
        { context: contextFor(outsider) }
      ),
      "NOT_FOUND"
    );
  });

  test("digests email unread notifications once per interval", async () => {
    const { alice, bob, workspace, team } = await setup();
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Fix <login>",
      assigneeId: bob.id,
    });
    await processIssueEvents(db);
    const mailer = createMemoryMailer();
    const now = new Date();

    // Too fresh: the app gets a chance to show it first.
    expect(await sendNotificationDigests(db, { mailer, appUrl, now })).toBe(0);

    const later = new Date(now.getTime() + 15 * MINUTE);
    expect(
      await sendNotificationDigests(db, { mailer, appUrl, now: later })
    ).toBe(1);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.text).toContain("ENG-1 Fix <login>");
    expect(mailer.sent[0]?.text).toContain("Alice assigned you");
    expect(mailer.sent[0]?.html).not.toContain("Fix <login>");
    // Providers get the kind of email, and a key that's the same for a
    // retry of the same digest.
    expect(mailer.sent[0]?.category).toBe("digest");
    expect(mailer.sent[0]?.idempotencyKey).toMatch(DIGEST_KEY);

    // Already emailed: nothing new to send.
    expect(
      await sendNotificationDigests(db, {
        mailer,
        appUrl,
        now: new Date(later.getTime() + 25 * 60 * MINUTE),
      })
    ).toBe(0);
  });

  test("digests respect the setting and skip read notifications", async () => {
    const { alice, bob, carol, workspace, team } = await setup();
    await updateNotificationSettings(db, {
      userId: bob.id,
      emailDigest: "off",
    });
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "For Bob",
      assigneeId: bob.id,
    });
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "For Carol",
      assigneeId: carol.id,
    });
    await processIssueEvents(db);
    await markNotifications(db, {
      workspaceId: workspace.id,
      userId: carol.id,
      read: true,
    });
    const mailer = createMemoryMailer();
    const later = new Date(Date.now() + 15 * MINUTE);
    expect(
      await sendNotificationDigests(db, { mailer, appUrl, now: later })
    ).toBe(0);

    // Without an email provider nothing is attempted at all.
    expect(
      await sendNotificationDigests(db, {
        mailer: createMailer({}),
        appUrl,
        now: later,
      })
    ).toBe(0);
  });

  test("subscription can be read and changed through the API", async () => {
    const { alice, bob, workspace, team } = await setup();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: alice.id,
      title: "Fix login",
    });
    const context = { context: contextFor(bob) };
    expect(
      await call(
        appRouter.notifications.subscription,
        { workspaceId: workspace.id, issueId: created.id },
        context
      )
    ).toEqual({ subscribed: false });
    await call(
      appRouter.notifications.setSubscribed,
      { workspaceId: workspace.id, issueId: created.id, subscribed: true },
      context
    );
    await createComment(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      authorId: alice.id,
      body: "Anyone?",
    });
    await processIssueEvents(db);
    expect(await inboxFor(created.id)).toEqual([
      { userId: bob.id, type: "comment" },
    ]);
  });
});
