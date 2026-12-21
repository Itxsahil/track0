import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import { createComment } from "../src/services/comments";
import {
  createIssue,
  listIssueActivity,
  listIssues,
  moveIssue,
  setIssueArchived,
  setIssueLabels,
  updateIssue,
} from "../src/services/issues";
import { createLabel, deleteLabel, listLabels } from "../src/services/labels";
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
beforeEach(truncateAll);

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
  const issue = (title: string, extra: { stateId?: string } = {}) =>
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

describe("moving issues", () => {
  test("drops an issue between two others in the same column", async () => {
    const { owner, workspace, issue } = await setup();
    const c = await issue("C");
    const b = await issue("B");
    const a = await issue("A");
    // Column order is now A, B, C. Move C between A and B.
    await moveIssue(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: c.id,
      previousId: a.id,
      nextId: b.id,
    });
    const listed = await listIssues(db, { workspaceId: workspace.id });
    expect(listed.map((row) => row.title)).toEqual(["A", "C", "B"]);
  });

  test("moving into another column changes the state and logs it", async () => {
    const { owner, workspace, state, issue } = await setup();
    const todo = state("In Progress");
    const existing = await issue("Already started", { stateId: todo.id });
    const moved = await issue("Moving");

    const result = await moveIssue(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: moved.id,
      stateId: todo.id,
      previousId: existing.id,
    });
    expect(result.stateName).toBe("In Progress");
    expect(result.startedAt).not.toBeNull();

    const column = await listIssues(db, {
      workspaceId: workspace.id,
      stateId: todo.id,
    });
    expect(column.map((row) => row.title)).toEqual([
      "Already started",
      "Moving",
    ]);
    const activity = await listIssueActivity(db, workspace.id, moved.id);
    expect(activity.map((event) => event.type)).toEqual([
      "created",
      "state_changed",
    ]);
  });

  test("a neighbour from another column is rejected", async () => {
    const { owner, workspace, state, issue } = await setup();
    const elsewhere = await issue("Elsewhere", {
      stateId: state("Done").id,
    });
    const moving = await issue("Moving");
    await expectORPCError(
      moveIssue(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: moving.id,
        previousId: elsewhere.id,
      }),
      "BAD_REQUEST"
    );
  });
});

describe("archiving", () => {
  test("archived issues leave lists until asked for", async () => {
    const { owner, workspace, issue } = await setup();
    const kept = await issue("Kept");
    const gone = await issue("Gone");
    await setIssueArchived(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: gone.id,
      archived: true,
    });

    const visible = await listIssues(db, { workspaceId: workspace.id });
    expect(visible.map((row) => row.id)).toEqual([kept.id]);
    const all = await listIssues(db, {
      workspaceId: workspace.id,
      includeArchived: true,
    });
    expect(all).toHaveLength(2);
  });
});

describe("labels", () => {
  test("team labels are only offered to that team", async () => {
    const { workspace, team } = await setup();
    const design = await createTeam(db, {
      workspaceId: workspace.id,
      key: "DES",
      name: "Design",
    });
    await createLabel(db, {
      workspaceId: workspace.id,
      name: "Bug",
      color: "#eb5757",
    });
    await createLabel(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      name: "Backend",
      color: "#5e6ad2",
    });

    const forDesign = await listLabels(db, workspace.id, design.id);
    expect(forDesign.map((row) => row.name)).toEqual(["Bug"]);
    const forEng = await listLabels(db, workspace.id, team.id);
    expect(forEng.map((row) => row.name)).toEqual(["Backend", "Bug"]);
  });

  test("label names are unique in their scope", async () => {
    const { workspace } = await setup();
    const input = { workspaceId: workspace.id, name: "Bug", color: "#eb5757" };
    await createLabel(db, input);
    await expectORPCError(createLabel(db, input), "CONFLICT");
  });

  test("setting labels logs what was added and removed", async () => {
    const { owner, workspace, issue } = await setup();
    const bug = await createLabel(db, {
      workspaceId: workspace.id,
      name: "Bug",
      color: "#eb5757",
    });
    const ui = await createLabel(db, {
      workspaceId: workspace.id,
      name: "UI",
      color: "#f2c94c",
    });
    const target = await issue("Labelled");
    const base = {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: target.id,
    };

    const first = await setIssueLabels(db, { ...base, labelIds: [bug.id] });
    expect(first.labelIds).toEqual([bug.id]);
    const second = await setIssueLabels(db, { ...base, labelIds: [ui.id] });
    expect(second.labelIds).toEqual([ui.id]);

    const activity = await listIssueActivity(db, workspace.id, target.id);
    const changes = activity.filter((event) => event.type === "labels_changed");
    expect(changes.map((event) => event.data)).toEqual([
      { added: [bug.id], removed: [] },
      { added: [ui.id], removed: [bug.id] },
    ]);

    const filtered = await listIssues(db, {
      workspaceId: workspace.id,
      labelId: ui.id,
    });
    expect(filtered.map((row) => row.id)).toEqual([target.id]);
  });

  test("another team's label can't be put on an issue", async () => {
    const { owner, workspace, issue } = await setup();
    const design = await createTeam(db, {
      workspaceId: workspace.id,
      key: "DES",
      name: "Design",
    });
    const designOnly = await createLabel(db, {
      workspaceId: workspace.id,
      teamId: design.id,
      name: "Figma",
      color: "#a259ff",
    });
    const target = await issue("Engineering issue");
    await expectORPCError(
      setIssueLabels(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: target.id,
        labelIds: [designOnly.id],
      }),
      "BAD_REQUEST"
    );
  });

  test("deleting a label removes it from issues", async () => {
    const { owner, workspace, issue } = await setup();
    const bug = await createLabel(db, {
      workspaceId: workspace.id,
      name: "Bug",
      color: "#eb5757",
    });
    const target = await issue("Labelled");
    await setIssueLabels(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: target.id,
      labelIds: [bug.id],
    });
    await deleteLabel(db, workspace.id, bug.id);
    const [row] = await listIssues(db, { workspaceId: workspace.id });
    expect(row?.labelIds).toEqual([]);
  });
});

describe("sub-issues", () => {
  test("parents count their sub-issues and finished ones", async () => {
    const { owner, workspace, state, issue } = await setup();
    const parent = await issue("Parent");
    const base = { workspaceId: workspace.id, actorId: owner.id };
    const first = await issue("Child 1");
    const second = await issue("Child 2");
    await updateIssue(db, { ...base, issueId: first.id, parentId: parent.id });
    await updateIssue(db, {
      ...base,
      issueId: second.id,
      parentId: parent.id,
      stateId: state("Done").id,
    });

    const parentRow = (
      await listIssues(db, { workspaceId: workspace.id })
    ).find((candidate) => candidate.id === parent.id);
    expect(parentRow?.subIssueCount).toBe(2);
    expect(parentRow?.subIssueDoneCount).toBe(1);

    const children = await listIssues(db, {
      workspaceId: workspace.id,
      parentId: parent.id,
    });
    expect(children).toHaveLength(2);
  });

  test("an issue can't become a sub-issue of its own sub-issue", async () => {
    const { owner, workspace, issue } = await setup();
    const base = { workspaceId: workspace.id, actorId: owner.id };
    const top = await issue("Top");
    const middle = await issue("Middle");
    const bottom = await issue("Bottom");
    await updateIssue(db, { ...base, issueId: middle.id, parentId: top.id });
    await updateIssue(db, { ...base, issueId: bottom.id, parentId: middle.id });

    await expectORPCError(
      updateIssue(db, { ...base, issueId: top.id, parentId: bottom.id }),
      "BAD_REQUEST"
    );
  });
});

describe("comments", () => {
  test("members comment; only the author edits; admins can delete", async () => {
    const { owner, workspace, issue } = await setup();
    const teammate = await createUser("Teammate");
    await addMember(workspace.id, teammate.id);
    const target = await issue("Discuss");
    const asTeammate = { context: contextFor(teammate) };
    const asOwner = { context: contextFor(owner) };

    const created = await call(
      appRouter.comments.create,
      { workspaceId: workspace.id, issueId: target.id, body: "First!" },
      asTeammate
    );
    expect(created.author?.name).toBe("Teammate");

    await expectORPCError(
      call(
        appRouter.comments.update,
        { workspaceId: workspace.id, commentId: created.id, body: "Edited" },
        asOwner
      ),
      "FORBIDDEN"
    );
    const edited = await call(
      appRouter.comments.update,
      { workspaceId: workspace.id, commentId: created.id, body: "Edited" },
      asTeammate
    );
    expect(edited.body).toBe("Edited");

    await call(
      appRouter.comments.delete,
      { workspaceId: workspace.id, commentId: created.id },
      asOwner
    );
    const remaining = await call(
      appRouter.comments.list,
      { workspaceId: workspace.id, issueId: target.id },
      asOwner
    );
    expect(remaining).toEqual([]);
  });

  test("members can't delete someone else's comment", async () => {
    const { owner, workspace, issue } = await setup();
    const teammate = await createUser("Teammate");
    await addMember(workspace.id, teammate.id);
    const target = await issue("Discuss");
    const ownersComment = await createComment(db, {
      workspaceId: workspace.id,
      issueId: target.id,
      authorId: owner.id,
      body: "Mine",
    });
    await expectORPCError(
      call(
        appRouter.comments.delete,
        { workspaceId: workspace.id, commentId: ownersComment.id },
        { context: contextFor(teammate) }
      ),
      "FORBIDDEN"
    );
  });
});

describe("realtime", () => {
  test("changes are announced to the workspace, with ids only", async () => {
    const { owner, workspace, team } = await setup();
    const recorder = recordingPublish();
    const context = { context: contextFor(owner, recorder.publish) };

    const created = await call(
      appRouter.issues.create,
      { workspaceId: workspace.id, teamId: team.id, title: "Live" },
      context
    );
    await call(
      appRouter.issues.update,
      { workspaceId: workspace.id, issueId: created.id, priority: 2 },
      context
    );
    await call(
      appRouter.comments.create,
      { workspaceId: workspace.id, issueId: created.id, body: "Hi" },
      context
    );

    expect(
      recorder.events.map(({ workspaceId, event }) => [
        workspaceId,
        event.entity,
        event.action,
      ])
    ).toEqual([
      [workspace.id, "issue", "created"],
      [workspace.id, "issue", "updated"],
      [workspace.id, "comment", "created"],
    ]);
    expect(recorder.events[2]?.event.issueId).toBe(created.id);
    expect(
      recorder.events.every(({ event }) => event.actorId === owner.id)
    ).toBe(true);
  });

  test("a failed change announces nothing", async () => {
    const { owner, workspace } = await setup();
    const recorder = recordingPublish();
    await expectORPCError(
      call(
        appRouter.issues.update,
        {
          workspaceId: workspace.id,
          issueId: crypto.randomUUID(),
          priority: 1,
        },
        { context: contextFor(owner, recorder.publish) }
      ),
      "NOT_FOUND"
    );
    expect(recorder.events).toEqual([]);
  });
});

describe("lookup by id", () => {
  test("finds an issue by id only inside its workspace", async () => {
    const mine = await setup();
    const theirs = await setup();
    const created = await mine.issue("Mine");
    const found = await call(
      appRouter.issues.getById,
      { workspaceId: mine.workspace.id, issueId: created.id },
      { context: contextFor(mine.owner) }
    );
    expect(found.identifier).toBe("ENG-1");
    await expectORPCError(
      call(
        appRouter.issues.getById,
        { workspaceId: theirs.workspace.id, issueId: created.id },
        { context: contextFor(theirs.owner) }
      ),
      "NOT_FOUND"
    );
  });
});

describe("members", () => {
  test("lists members with names and roles", async () => {
    const { owner, workspace } = await setup();
    const teammate = await createUser("Teammate");
    await addMember(workspace.id, teammate.id);
    const members = await call(
      appRouter.workspaces.members,
      { workspaceId: workspace.id },
      { context: contextFor(owner) }
    );
    expect(members.map((row) => [row.name, row.role])).toEqual([
      ["Owner", "owner"],
      ["Teammate", "member"],
    ]);
  });
});
