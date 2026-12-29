import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call } from "@orpc/server";
import { zeroDrizzle } from "@rocicorp/zero/server/adapters/drizzle";
import { member } from "@track0/db/schema/auth";
import { queries, schema } from "@track0/zero";
import { and, eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import { createTeam } from "../src/services/teams";
import { toIssue } from "../src/synced-issue";
import type { Change } from "../src/zero";
import { createZeroDbProvider, runServerMutator } from "../src/zero";
import {
  createZeroToken,
  verifyZeroToken,
  ZERO_TOKEN_TTL_MS,
  zeroTokenKey,
} from "../src/zero-token";
import {
  addMember,
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  truncateAll,
} from "./helpers";

const zql = zeroDrizzle(schema, db);

describe("sync tokens", () => {
  const key = zeroTokenKey("a-test-secret-that-is-long-enough-to-use");

  test("name the user and their sign-in until they expire", () => {
    const now = Date.now();
    const { token, expiresAt } = createZeroToken(
      key,
      { userId: "user-1", signInMethod: "google" },
      now
    );
    expect(expiresAt).toBe(now + ZERO_TOKEN_TTL_MS);
    expect(verifyZeroToken(key, token, now)).toEqual({
      userId: "user-1",
      signInMethod: "google",
    });
    expect(verifyZeroToken(key, token, expiresAt)).toBeNull();
    const unknown = createZeroToken(key, { userId: "user-1" }, now).token;
    expect(verifyZeroToken(key, unknown, now)?.signInMethod).toBeNull();
  });

  test("are refused when forged or signed with another key", () => {
    const { token } = createZeroToken(key, { userId: "user-1" });
    const [version, , signature] = token.split(".");
    const forgedBody = Buffer.from(
      JSON.stringify({ sub: "admin", exp: Date.now() + 60_000 })
    ).toString("base64url");
    expect(
      verifyZeroToken(key, `${version}.${forgedBody}.${signature}`)
    ).toBeNull();
    const otherKey = zeroTokenKey("another-secret-that-is-long-enough-too");
    expect(verifyZeroToken(otherKey, token)).toBeNull();
    expect(verifyZeroToken(key, "not-a-token")).toBeNull();
  });
});

describe("synced teams follow the team access rules", () => {
  beforeAll(migrateFresh);
  beforeEach(truncateAll);

  /** ENG is public, SEC private (owner only), OPS public with the guest. */
  async function setup() {
    const owner = await createUser("Owner");
    const workspace = await createWorkspace(owner.id);
    const W = { workspaceId: workspace.id };
    const people = {
      owner,
      member: await createUser("Member"),
      admin: await createUser("Admin"),
      guest: await createUser("Guest"),
      outsider: await createUser("Outsider"),
    };
    await addMember(workspace.id, people.member.id);
    // Better Auth stores several roles comma-separated; the first counts.
    await addMember(workspace.id, people.admin.id, "admin,member");
    await addMember(workspace.id, people.guest.id, "guest");
    await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
    await createTeam(db, {
      ...W,
      key: "SEC",
      name: "Security",
      private: true,
      creatorId: owner.id,
    });
    const ops = await createTeam(db, { ...W, key: "OPS", name: "Ops" });
    await call(
      appRouter.teams.addMember,
      { ...W, teamId: ops.id, userId: people.guest.id },
      { context: contextFor(owner) }
    );
    return { W, people, workspace };
  }

  async function syncedKeys(workspaceId: string, userId: string) {
    const rows = await zql.run(
      queries.teams.visible.fn({ args: { workspaceId }, ctx: { userId } })
    );
    return rows.map((row) => row.key).sort();
  }

  async function apiKeys(
    workspaceId: string,
    user: Awaited<ReturnType<typeof createUser>>
  ) {
    const rows = await call(
      appRouter.teams.list,
      { workspaceId },
      { context: contextFor(user) }
    );
    return rows.map((row) => row.key).sort();
  }

  test("each role sees the same teams as through the API", async () => {
    const { W, people } = await setup();
    expect(await syncedKeys(W.workspaceId, people.owner.id)).toEqual([
      "ENG",
      "OPS",
      "SEC",
    ]);
    expect(await syncedKeys(W.workspaceId, people.admin.id)).toEqual([
      "ENG",
      "OPS",
      "SEC",
    ]);
    expect(await syncedKeys(W.workspaceId, people.member.id)).toEqual([
      "ENG",
      "OPS",
    ]);
    expect(await syncedKeys(W.workspaceId, people.guest.id)).toEqual(["OPS"]);
    const users = [people.owner, people.member, people.guest];
    const synced = await Promise.all(
      users.map((user) => syncedKeys(W.workspaceId, user.id))
    );
    const fromApi = await Promise.all(
      users.map((user) => apiKeys(W.workspaceId, user))
    );
    expect(synced).toEqual(fromApi);
  });

  test("people outside the workspace see nothing, team members included", async () => {
    const { W, people } = await setup();
    expect(await syncedKeys(W.workspaceId, people.outsider.id)).toEqual([]);
    // Leaving the workspace hides its teams, even ones joined before.
    await db
      .delete(member)
      .where(
        and(
          eq(member.organizationId, W.workspaceId),
          eq(member.userId, people.guest.id)
        )
      );
    expect(await syncedKeys(W.workspaceId, people.guest.id)).toEqual([]);
  });
});

describe("synced issues look the same as the API's list", () => {
  beforeAll(migrateFresh);
  beforeEach(truncateAll);

  test("identifiers, states, labels, sub-issues, blockers and SLAs match", async () => {
    const owner = await createUser("Owner");
    const workspace = await createWorkspace(owner.id);
    const W = { workspaceId: workspace.id };
    const as = { context: contextFor(owner) };
    const team = await createTeam(db, { ...W, key: "ENG", name: "Eng" });
    await call(
      appRouter.teams.updateProcess,
      {
        ...W,
        teamId: team.id,
        slaHours: { "1": 24, "2": 72, "3": null, "4": null },
      },
      as
    );
    const create = (title: string, extra: object = {}) =>
      call(
        appRouter.issues.create,
        { ...W, teamId: team.id, title, ...extra },
        as
      );
    const parent = await create("Parent", { priority: 1 });
    const child = await create("Child", { parentId: parent.id });
    await create("Second child", { parentId: parent.id });
    const blocker = await create("Blocker", { priority: 2 });
    const archived = await create("Archived");
    await call(
      appRouter.issues.addRelation,
      { ...W, issueId: blocker.id, relatedIssueId: parent.id, kind: "blocks" },
      as
    );
    const bug = await call(
      appRouter.labels.create,
      { ...W, name: "Bug", color: "#ff0000" },
      as
    );
    const ui = await call(
      appRouter.labels.create,
      { ...W, name: "UI", color: "#00ff00" },
      as
    );
    await call(
      appRouter.issues.setLabels,
      { ...W, issueId: parent.id, labelIds: [ui.id, bug.id] },
      as
    );
    const states = await call(
      appRouter.teams.states,
      { ...W, teamId: team.id },
      as
    );
    const done = states.find((state) => state.category === "completed");
    await call(
      appRouter.issues.update,
      {
        ...W,
        issueId: child.id,
        stateId: done?.id,
        dueDate: "2027-01-31",
        description: "Some **notes**",
      },
      as
    );
    await call(
      appRouter.issues.setArchived,
      { ...W, issueId: archived.id, archived: true },
      as
    );

    const fromApi = await call(
      appRouter.issues.list,
      { ...W, teamId: team.id, limit: 1000 },
      as
    );
    const rows = await zql.run(
      queries.issues.team.fn({
        args: { ...W, teamId: team.id },
        ctx: { userId: owner.id },
      })
    );
    const now = new Date();
    const synced = rows.map((row) => toIssue(row, now));
    expect(synced).toEqual(fromApi);
    expect(synced.map((issue) => issue?.identifier)).not.toContain(
      archived.identifier
    );
    const syncedParent = synced.find((issue) => issue?.id === parent.id);
    expect(syncedParent?.subIssueCount).toBe(2);
    expect(syncedParent?.subIssueDoneCount).toBe(1);
    expect(syncedParent?.blockedByCount).toBe(1);
    expect(syncedParent?.slaStatus).toBe("on_track");

    // The issue page and My issues read the same issues one at a time.
    const ctx = { userId: owner.id };
    const byNumber = await zql.run(
      queries.issues.byNumber.fn({
        args: { ...W, teamId: team.id, number: parent.number },
        ctx,
      })
    );
    expect(byNumber && toIssue(byNumber, now)).toEqual(syncedParent);
    const byId = await zql.run(
      queries.issues.byId.fn({ args: { ...W, issueId: parent.id }, ctx })
    );
    expect(byId?.id).toBe(parent.id);
    const children = await zql.run(
      queries.issues.children.fn({ args: { ...W, issueId: parent.id }, ctx })
    );
    expect(children.map((row) => toIssue(row, now))).toEqual(
      await call(appRouter.issues.list, { ...W, parentId: parent.id }, as)
    );
    await call(
      appRouter.issues.update,
      { ...W, issueId: blocker.id, assigneeId: owner.id },
      as
    );
    const mine = await zql.run(queries.issues.mine.fn({ args: W, ctx }));
    expect(mine.map((row) => row.id)).toEqual([blocker.id]);
  });

  test("sub-issues and blockers in a private team stay with its members", async () => {
    const owner = await createUser("Owner");
    const someone = await createUser("Member");
    const workspace = await createWorkspace(owner.id);
    const W = { workspaceId: workspace.id };
    await addMember(workspace.id, someone.id);
    const as = { context: contextFor(owner) };
    const eng = await createTeam(db, { ...W, key: "ENG", name: "Eng" });
    const sec = await createTeam(db, {
      ...W,
      key: "SEC",
      name: "Security",
      private: true,
      creatorId: owner.id,
    });
    const parent = await call(
      appRouter.issues.create,
      { ...W, teamId: eng.id, title: "Parent" },
      as
    );
    await call(
      appRouter.issues.create,
      { ...W, teamId: eng.id, title: "Open child", parentId: parent.id },
      as
    );
    await call(
      appRouter.issues.create,
      { ...W, teamId: sec.id, title: "Secret child", parentId: parent.id },
      as
    );
    const blocker = await call(
      appRouter.issues.create,
      { ...W, teamId: sec.id, title: "Secret blocker" },
      as
    );
    await call(
      appRouter.issues.addRelation,
      { ...W, issueId: blocker.id, relatedIssueId: parent.id, kind: "blocks" },
      as
    );

    const syncedParent = async (userId: string) => {
      const rows = await zql.run(
        queries.issues.team.fn({
          args: { ...W, teamId: eng.id },
          ctx: { userId },
        })
      );
      return rows.find((row) => row.id === parent.id);
    };

    const forOwner = await syncedParent(owner.id);
    expect(forOwner?.children.map((child) => child.title).sort()).toEqual([
      "Open child",
      "Secret child",
    ]);
    expect(forOwner?.incomingRelations.map((r) => r.source?.title)).toEqual([
      "Secret blocker",
    ]);

    // Zero would send these rows whole, so the member gets none of them.
    const forMember = await syncedParent(someone.id);
    expect(forMember?.children.map((child) => child.title)).toEqual([
      "Open child",
    ]);
    expect(forMember?.incomingRelations).toEqual([]);

    // Asking for the private issue directly doesn't give it away either.
    const ctx = { userId: someone.id };
    const [byNumber, byId, children] = await Promise.all([
      zql.run(
        queries.issues.byNumber.fn({
          args: { ...W, teamId: sec.id, number: blocker.number },
          ctx,
        })
      ),
      zql.run(
        queries.issues.byId.fn({ args: { ...W, issueId: blocker.id }, ctx })
      ),
      zql.run(
        queries.issues.children.fn({ args: { ...W, issueId: parent.id }, ctx })
      ),
    ]);
    expect(byNumber).toBeUndefined();
    expect(byId).toBeUndefined();
    expect(children.map((child) => child.title)).toEqual(["Open child"]);
  });
});

describe("issue changes through Zero run the API's services", () => {
  beforeAll(migrateFresh);
  beforeEach(truncateAll);

  const dbProvider = createZeroDbProvider(db);

  /** Runs a server mutator the way /zero/mutate does, in Zero's transaction. */
  async function runMutation(userId: string, name: string, args: object) {
    const changes: Change[] = [];
    await dbProvider.transaction(
      (tx) =>
        runServerMutator(
          tx,
          name,
          JSON.parse(JSON.stringify(args)),
          { userId },
          changes
        ),
      {
        upstreamSchema: "track0_0",
        clientGroupID: "group",
        clientID: "client",
        mutationID: 1,
      }
    );
    return changes;
  }

  test("a state change records history and leaves triage; outsiders are refused", async () => {
    const owner = await createUser("Owner");
    const outsider = await createUser("Outsider");
    const workspace = await createWorkspace(owner.id);
    const W = { workspaceId: workspace.id };
    const as = { context: contextFor(owner) };
    const team = await createTeam(db, { ...W, key: "ENG", name: "Eng" });
    const issue = await call(
      appRouter.issues.create,
      { ...W, teamId: team.id, title: "Ship sync" },
      as
    );
    const states = await call(
      appRouter.teams.states,
      { ...W, teamId: team.id },
      as
    );
    const started = states.find((state) => state.category === "started");
    if (!started) {
      throw new Error("No started state");
    }

    const changes = await runMutation(owner.id, "issue.update", {
      ...W,
      issueId: issue.id,
      stateId: started.id,
      priority: 2,
    });
    expect(changes.map((change) => change.event.id)).toEqual([issue.id]);
    const after = await call(
      appRouter.issues.get,
      { ...W, identifier: issue.identifier },
      as
    );
    expect(after.stateName).toBe(started.name);
    expect(after.priority).toBe(2);
    expect(after.startedAt).not.toBeNull();
    const activity = await call(
      appRouter.issues.activity,
      { ...W, issueId: issue.id },
      as
    );
    expect(activity.map((entry) => entry.type)).toContain("state_changed");

    await expect(
      runMutation(outsider.id, "issue.update", {
        ...W,
        issueId: issue.id,
        title: "Taken over",
      })
    ).rejects.toThrow("Workspace not found");
  });
});
