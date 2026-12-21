import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import {
  createIssue,
  getIssueById,
  listIssueActivity,
  updateIssue,
} from "../src/services/issues";
import {
  addRelation,
  listRelations,
  removeRelation,
} from "../src/services/relations";
import { createTeam } from "../src/services/teams";
import { normalizeViewQuery } from "../src/services/views";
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

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const issue = (title: string) =>
    createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title,
    });
  return { owner, workspace, team, issue };
}

async function expectORPCError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect(error instanceof ORPCError ? error.code : null).toBe(code);
}

describe("issue relations", () => {
  test("blocking reads both ways and counts open blockers", async () => {
    const { owner, workspace, team, issue } = await setup();
    const api = await issue("Build the API");
    const ui = await issue("Build the UI");
    await addRelation(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: ui.id,
      relatedIssueId: api.id,
      kind: "blocked_by",
    });
    const fromApi = await listRelations(db, workspace.id, api.id);
    const fromUi = await listRelations(db, workspace.id, ui.id);
    expect(fromApi.map((row) => [row.kind, row.issue.id])).toEqual([
      ["blocks", ui.id],
    ]);
    expect(fromUi.map((row) => [row.kind, row.issue.id])).toEqual([
      ["blocked_by", api.id],
    ]);
    expect((await getIssueById(db, workspace.id, ui.id)).blockedByCount).toBe(
      1
    );

    // Finishing the blocker unblocks the issue.
    const done = team.states.find((state) => state.name === "Done");
    await updateIssue(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: api.id,
      stateId: done?.id,
    });
    expect((await getIssueById(db, workspace.id, ui.id)).blockedByCount).toBe(
      0
    );

    // The reverse would be a loop.
    await expectORPCError(
      addRelation(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: ui.id,
        relatedIssueId: api.id,
        kind: "blocks",
      }),
      "BAD_REQUEST"
    );
  });

  test("related is stored once, whichever side adds it", async () => {
    const { owner, workspace, issue } = await setup();
    const a = await issue("A");
    const b = await issue("B");
    await addRelation(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: a.id,
      relatedIssueId: b.id,
      kind: "related",
    });
    await addRelation(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: b.id,
      relatedIssueId: a.id,
      kind: "related",
    });
    const relations = await listRelations(db, workspace.id, a.id);
    expect(relations.map((row) => row.kind)).toEqual(["related"]);

    const [only] = relations;
    if (!only) {
      throw new Error("Expected a relation");
    }
    await removeRelation(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      relationId: only.id,
    });
    expect(await listRelations(db, workspace.id, b.id)).toEqual([]);
    const types = (await listIssueActivity(db, workspace.id, b.id)).map(
      (event) => event.type
    );
    expect(types).toEqual(["created", "relation_added", "relation_removed"]);
  });

  test("marking a duplicate closes it in the Duplicate state", async () => {
    const { owner, workspace, issue } = await setup();
    const original = await issue("Login is broken");
    const copy = await issue("Can't log in");
    await addRelation(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: copy.id,
      relatedIssueId: original.id,
      kind: "duplicate_of",
    });
    const closed = await getIssueById(db, workspace.id, copy.id);
    expect(closed.stateName).toBe("Duplicate");
    expect(closed.canceledAt).not.toBeNull();
    const fromOriginal = await listRelations(db, workspace.id, original.id);
    expect(fromOriginal.map((row) => row.kind)).toEqual(["duplicated_by"]);
  });

  test("issues must be in the workspace and not the same issue", async () => {
    const { owner, workspace, issue } = await setup();
    const mine = await issue("Mine");
    const stranger = await createUser("Stranger");
    const theirs = await createWorkspace(stranger.id, "Theirs");
    const theirTeam = await createTeam(db, {
      workspaceId: theirs.id,
      key: "THR",
      name: "Theirs",
    });
    const other = await createIssue(db, {
      workspaceId: theirs.id,
      teamId: theirTeam.id,
      actorId: stranger.id,
      title: "Not yours",
    });
    await expectORPCError(
      addRelation(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: mine.id,
        relatedIssueId: other.id,
        kind: "related",
      }),
      "NOT_FOUND"
    );
    await expectORPCError(
      addRelation(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: mine.id,
        relatedIssueId: mine.id,
        kind: "related",
      }),
      "BAD_REQUEST"
    );
  });
});

describe("saved views", () => {
  test("keeps only known filters, in a fixed order", () => {
    expect(
      normalizeViewQuery("view=board&evil=1&assignee=me&priority=2&label=x")
    ).toBe("assignee=me&priority=2&label=x&view=board");
  });

  test("private views stay private; shared ones are editable by owners and admins", async () => {
    const { owner, workspace, team } = await setup();
    const member = await createUser("Member");
    await addMember(workspace.id, member.id);

    const mine = await call(
      appRouter.views.create,
      {
        workspaceId: workspace.id,
        name: "My urgent",
        query: "assignee=me&priority=1",
        teamId: team.id,
        shared: false,
      },
      { context: contextFor(member) }
    );
    const shared = await call(
      appRouter.views.create,
      { workspaceId: workspace.id, name: "Board", query: "view=board" },
      { context: contextFor(member) }
    );

    const ownerSees = await call(
      appRouter.views.list,
      { workspaceId: workspace.id },
      { context: contextFor(owner) }
    );
    expect(ownerSees.map((view) => view.name)).toEqual(["Board"]);

    // The workspace owner can rename the shared view but can't see the private one.
    const renamed = await call(
      appRouter.views.update,
      { workspaceId: workspace.id, viewId: shared.id, name: "Team board" },
      { context: contextFor(owner) }
    );
    expect(renamed.name).toBe("Team board");
    await expectORPCError(
      call(
        appRouter.views.delete,
        { workspaceId: workspace.id, viewId: mine.id },
        { context: contextFor(owner) }
      ),
      "NOT_FOUND"
    );

    // Another member can see the shared view but not change it.
    const other = await createUser("Other");
    await addMember(workspace.id, other.id);
    await expectORPCError(
      call(
        appRouter.views.update,
        { workspaceId: workspace.id, viewId: shared.id, name: "Mine now" },
        { context: contextFor(other) }
      ),
      "FORBIDDEN"
    );

    const outsider = await createUser("Outsider");
    await expectORPCError(
      call(
        appRouter.views.list,
        { workspaceId: workspace.id },
        { context: contextFor(outsider) }
      ),
      "NOT_FOUND"
    );
  });
});
