import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { createMemoryMailer } from "@track0/email";
import { appRouter } from "../src/routers/index";
import { createIssue } from "../src/services/issues";

import {
  processIssueEvents,
  sendNotificationDigests,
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

async function codeOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  return error instanceof ORPCError ? error.code : "OK";
}

/**
 * ENG is public, SEC is private (only its members), OPS is public and the
 * guest belongs to it.
 */
async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const member = await createUser("Member");
  await addMember(workspace.id, member.id);
  const guest = await createUser("Guest");
  await addMember(workspace.id, guest.id, "guest");
  const as = {
    owner: { context: contextFor(owner) },
    member: { context: contextFor(member) },
    guest: { context: contextFor(guest) },
  };
  const W = { workspaceId: workspace.id };
  const eng = await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
  const sec = await createTeam(db, {
    ...W,
    key: "SEC",
    name: "Security",
    private: true,
    creatorId: owner.id,
  });
  const ops = await createTeam(db, { ...W, key: "OPS", name: "Ops" });
  await call(
    appRouter.teams.addMember,
    { ...W, teamId: ops.id, userId: guest.id },
    as.owner
  );
  const issue = (teamId: string, title: string) =>
    createIssue(db, { ...W, teamId, actorId: owner.id, title });
  const engIssue = await issue(eng.id, "Public work");
  const secIssue = await issue(sec.id, "Rotate leaked credentials");
  const opsIssue = await issue(ops.id, "Renew certificates");
  return {
    owner,
    member,
    guest,
    workspace,
    W,
    as,
    eng,
    sec,
    ops,
    engIssue,
    secIssue,
    opsIssue,
  };
}

const keys = (rows: { key: string }[]) => rows.map((row) => row.key).sort();
const titles = (rows: { title: string }[]) =>
  rows.map((row) => row.title).sort();

describe("who sees which teams", () => {
  test("owners see all, members skip private teams, guests see their teams", async () => {
    const { W, as } = await setup();
    expect(keys(await call(appRouter.teams.list, W, as.owner))).toEqual([
      "ENG",
      "OPS",
      "SEC",
    ]);
    expect(keys(await call(appRouter.teams.list, W, as.member))).toEqual([
      "ENG",
      "OPS",
    ]);
    expect(keys(await call(appRouter.teams.list, W, as.guest))).toEqual([
      "OPS",
    ]);
  });

  test("issue lists and search only include visible teams", async () => {
    const { W, as, sec } = await setup();
    expect(titles(await call(appRouter.issues.list, W, as.member))).toEqual([
      "Public work",
      "Renew certificates",
    ]);
    expect(titles(await call(appRouter.issues.list, W, as.guest))).toEqual([
      "Renew certificates",
    ]);
    expect(
      await codeOf(
        call(appRouter.issues.list, { ...W, teamId: sec.id }, as.member)
      )
    ).toBe("NOT_FOUND");
    const found = await call(
      appRouter.issues.search,
      { ...W, query: "leaked" },
      as.member
    );
    expect(found).toEqual([]);
    const ownerFound = await call(
      appRouter.issues.search,
      { ...W, query: "leaked" },
      as.owner
    );
    expect(titles(ownerFound)).toEqual(["Rotate leaked credentials"]);
  });

  test("a private team's issue is NOT_FOUND everywhere for a non-member", async () => {
    const { W, as, secIssue } = await setup();
    const issueId = secIssue.id;
    const attempts = {
      get: call(appRouter.issues.get, { ...W, identifier: "SEC-1" }, as.member),
      getById: call(appRouter.issues.getById, { ...W, issueId }, as.member),
      activity: call(appRouter.issues.activity, { ...W, issueId }, as.member),
      relations: call(appRouter.issues.relations, { ...W, issueId }, as.member),
      update: call(
        appRouter.issues.update,
        { ...W, issueId, title: "Mine now" },
        as.member
      ),
      archive: call(
        appRouter.issues.setArchived,
        { ...W, issueId, archived: true },
        as.member
      ),
      comments: call(appRouter.comments.list, { ...W, issueId }, as.member),
      comment: call(
        appRouter.comments.create,
        { ...W, issueId, body: "peek" },
        as.member
      ),
      subscribe: call(
        appRouter.notifications.setSubscribed,
        { ...W, issueId, subscribed: true },
        as.member
      ),
      fieldValues: call(appRouter.fields.values, { ...W, issueId }, as.member),
    };
    const codes = Object.fromEntries(
      await Promise.all(
        Object.entries(attempts).map(async ([name, attempt]) => [
          name,
          await codeOf(attempt),
        ])
      )
    );
    expect(Object.values(codes).every((code) => code === "NOT_FOUND")).toBe(
      true
    );
    // The owner can see it, and joining the team opens it up.
    expect(
      await codeOf(
        call(appRouter.issues.get, { ...W, identifier: "SEC-1" }, as.owner)
      )
    ).toBe("OK");
  });

  test("joining a private team gives a member access", async () => {
    const { W, as, sec, member } = await setup();
    await call(
      appRouter.teams.addMember,
      { ...W, teamId: sec.id, userId: member.id },
      as.owner
    );
    expect(keys(await call(appRouter.teams.list, W, as.member))).toContain(
      "SEC"
    );
    expect(
      await codeOf(
        call(appRouter.issues.get, { ...W, identifier: "SEC-1" }, as.member)
      )
    ).toBe("OK");
  });

  test("relations hide issues in teams the caller can't see", async () => {
    const { W, as, engIssue, secIssue } = await setup();
    const [relation] = await call(
      appRouter.issues.addRelation,
      {
        ...W,
        issueId: engIssue.id,
        relatedIssueId: secIssue.id,
        kind: "related",
      },
      as.owner
    );
    expect(
      await call(
        appRouter.issues.relations,
        { ...W, issueId: engIssue.id },
        as.member
      )
    ).toEqual([]);
    expect(
      await codeOf(
        call(
          appRouter.issues.removeRelation,
          { ...W, relationId: relation?.id ?? "" },
          as.member
        )
      )
    ).toBe("NOT_FOUND");
    expect(
      await codeOf(
        call(
          appRouter.issues.addRelation,
          {
            ...W,
            issueId: engIssue.id,
            relatedIssueId: secIssue.id,
            kind: "blocks",
          },
          as.member
        )
      )
    ).toBe("NOT_FOUND");
  });

  test("making a team private drops its issues from a member's inbox", async () => {
    const { W, as, member, owner, eng } = await setup();
    await createIssue(db, {
      ...W,
      teamId: eng.id,
      actorId: owner.id,
      title: "For the member",
      assigneeId: member.id,
    });
    await processIssueEvents(db);
    expect(
      (await call(appRouter.notifications.unreadCount, W, as.member)).count
    ).toBe(1);
    await call(
      appRouter.teams.setPrivate,
      { ...W, teamId: eng.id, private: true },
      as.owner
    );
    expect(await call(appRouter.notifications.list, W, as.member)).toEqual([]);
    expect(
      (await call(appRouter.notifications.unreadCount, W, as.member)).count
    ).toBe(0);
  });
});

test("email digests leave out issues the person can no longer see", async () => {
  const { W, as, member, owner, eng, ops } = await setup();
  await Promise.all(
    [
      [eng.id, "Becomes private"],
      [ops.id, "Stays public"],
    ].map(([teamId = "", title = ""]) =>
      createIssue(db, {
        ...W,
        teamId,
        actorId: owner.id,
        title,
        assigneeId: member.id,
      })
    )
  );
  await processIssueEvents(db);
  await call(
    appRouter.teams.setPrivate,
    { ...W, teamId: eng.id, private: true },
    as.owner
  );
  const mailer = createMemoryMailer();
  const later = new Date(Date.now() + 60 * 60 * 1000);
  await sendNotificationDigests(db, {
    mailer,
    appUrl: "http://localhost:3001",
    now: later,
  });
  const text = mailer.sent.map((mail) => mail.text).join("\n");
  expect(text).toContain("Stays public");
  expect(text).not.toContain("Becomes private");
});

describe("guests", () => {
  test("work on issues in their teams", async () => {
    const { W, as, ops, opsIssue } = await setup();
    const created = await call(
      appRouter.issues.create,
      { ...W, teamId: ops.id, title: "Filed by the contractor" },
      as.guest
    );
    expect(created.identifier).toBe("OPS-2");
    await call(
      appRouter.comments.create,
      { ...W, issueId: opsIssue.id, body: "Renewed on staging." },
      as.guest
    );
    await call(
      appRouter.issues.update,
      { ...W, issueId: opsIssue.id, priority: 2 },
      as.guest
    );
  });

  test("can't reach other teams or change the workspace", async () => {
    const { W, as, eng, engIssue } = await setup();
    const notFound = await Promise.all([
      codeOf(
        call(
          appRouter.issues.create,
          { ...W, teamId: eng.id, title: "Sneaky" },
          as.guest
        )
      ),
      codeOf(
        call(appRouter.issues.get, { ...W, identifier: "ENG-1" }, as.guest)
      ),
      codeOf(
        call(appRouter.comments.list, { ...W, issueId: engIssue.id }, as.guest)
      ),
    ]);
    expect(notFound).toEqual(["NOT_FOUND", "NOT_FOUND", "NOT_FOUND"]);

    const forbidden = await Promise.all([
      codeOf(
        call(
          appRouter.teams.create,
          { ...W, name: "Mine", key: "MINE" },
          as.guest
        )
      ),
      codeOf(
        call(
          appRouter.labels.create,
          { ...W, name: "Mine", color: "#ef4444" },
          as.guest
        )
      ),
      codeOf(
        call(
          appRouter.views.create,
          { ...W, name: "Mine", query: "" },
          as.guest
        )
      ),
      codeOf(call(appRouter.apiKeys.create, { ...W, name: "Mine" }, as.guest)),
      codeOf(call(appRouter.agents.list, W, as.guest)),
      codeOf(call(appRouter.imports.list, W, as.guest)),
    ]);
    expect(forbidden.every((code) => code === "FORBIDDEN")).toBe(true);
    expect(forbidden).toHaveLength(6);
  });

  test("see no projects or views, and no email addresses", async () => {
    const { W, as, eng, ops } = await setup();
    await call(
      appRouter.projects.create,
      { ...W, name: "Launch", teamIds: [eng.id, ops.id] },
      as.owner
    );
    await call(
      appRouter.views.create,
      { ...W, name: "Everything", query: "" },
      as.owner
    );
    expect(await call(appRouter.projects.list, W, as.guest)).toEqual([]);
    expect(await call(appRouter.views.list, W, as.guest)).toEqual([]);
    expect(
      (await call(appRouter.projects.list, W, as.member)).map((p) => p.name)
    ).toEqual(["Launch"]);
    const members = await call(appRouter.workspaces.members, W, as.guest);
    expect(members.every((entry) => entry.email === "")).toBe(true);
    const asMember = await call(appRouter.workspaces.members, W, as.member);
    expect(asMember.every((entry) => entry.email.includes("@"))).toBe(true);
  });

  test("only owners and admins manage team access", async () => {
    const { W, as, eng, guest } = await setup();
    const attempts = await Promise.all([
      codeOf(
        call(
          appRouter.teams.setPrivate,
          { ...W, teamId: eng.id, private: true },
          as.member
        )
      ),
      codeOf(
        call(
          appRouter.teams.addMember,
          { ...W, teamId: eng.id, userId: guest.id },
          as.member
        )
      ),
    ]);
    expect(attempts).toEqual(["FORBIDDEN", "FORBIDDEN"]);
  });
});
