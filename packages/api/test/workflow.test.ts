import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import {
  createIssue,
  getIssueById,
  listIssueActivity,
} from "../src/services/issues";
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

async function errorOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  return error instanceof ORPCError
    ? { code: error.code, message: error.message }
    : null;
}

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const asOwner = { context: contextFor(owner) };
  const workflow = () =>
    call(
      appRouter.teams.workflow,
      { workspaceId: workspace.id, teamId: team.id },
      asOwner
    );
  const byName = async (name: string) => {
    const found = (await workflow()).find((state) => state.name === name);
    if (!found) {
      throw new Error(`No state ${name}`);
    }
    return found;
  };
  return { owner, workspace, team, asOwner, workflow, byName };
}

describe("workflow editing", () => {
  test("a new state goes at the end of its category", async () => {
    const { workspace, team, asOwner, workflow } = await setup();
    await call(
      appRouter.teams.createState,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        name: "QA",
        category: "started",
        color: "#A855F7",
      },
      asOwner
    );
    const states = await workflow();
    expect(states.map((state) => state.name)).toEqual([
      "Backlog",
      "Todo",
      "In Progress",
      "In Review",
      "QA",
      "Done",
      "Canceled",
      "Duplicate",
    ]);
    expect(states.map((state) => state.position)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(states.find((state) => state.name === "QA")?.color).toBe("#a855f7");
  });

  test("renames and recolors, and refuses a name the team already has", async () => {
    const { workspace, asOwner, byName } = await setup();
    const review = await byName("In Review");
    await call(
      appRouter.teams.updateState,
      {
        workspaceId: workspace.id,
        stateId: review.id,
        name: "Code review",
        color: "#0ea5e9",
      },
      asOwner
    );
    expect((await byName("Code review")).color).toBe("#0ea5e9");

    const clash = await errorOf(
      call(
        appRouter.teams.updateState,
        { workspaceId: workspace.id, stateId: review.id, name: "Done" },
        asOwner
      )
    );
    expect(clash?.code).toBe("BAD_REQUEST");
    expect(clash?.message).toContain('already has a state called "Done"');

    const badColor = await errorOf(
      call(
        appRouter.teams.updateState,
        { workspaceId: workspace.id, stateId: review.id, color: "blue" },
        asOwner
      )
    );
    expect(badColor?.code).toBe("BAD_REQUEST");
  });

  test("reorders within a category but keeps categories grouped", async () => {
    const { workspace, team, asOwner, workflow } = await setup();
    const states = await workflow();
    const ids = states.map((state) => state.id);
    // Swap In Progress and In Review (both "started").
    const swapped = [ids[0], ids[1], ids[3], ids[2], ids[4], ids[5], ids[6]];
    await call(
      appRouter.teams.reorderStates,
      {
        workspaceId: workspace.id,
        teamId: team.id,
        stateIds: swapped.flatMap((id) => (id ? [id] : [])),
      },
      asOwner
    );
    expect((await workflow()).map((state) => state.name).slice(2, 4)).toEqual([
      "In Review",
      "In Progress",
    ]);

    // Done before Todo would split the categories.
    const mixed = [ids[0], ids[4], ids[1], ids[2], ids[3], ids[5], ids[6]];
    const refused = await errorOf(
      call(
        appRouter.teams.reorderStates,
        {
          workspaceId: workspace.id,
          teamId: team.id,
          stateIds: mixed.flatMap((id) => (id ? [id] : [])),
        },
        asOwner
      )
    );
    expect(refused?.code).toBe("BAD_REQUEST");

    const missing = await errorOf(
      call(
        appRouter.teams.reorderStates,
        {
          workspaceId: workspace.id,
          teamId: team.id,
          stateIds: ids.slice(1),
        },
        asOwner
      )
    );
    expect(missing?.code).toBe("BAD_REQUEST");
  });

  test("deleting a state moves its issues and records the change", async () => {
    const { owner, workspace, team, asOwner, byName, workflow } = await setup();
    const review = await byName("In Review");
    const done = await byName("Done");
    const issue = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Waiting for review",
      stateId: review.id,
    });
    expect((await byName("In Review")).issueCount).toBe(1);

    const result = await call(
      appRouter.teams.deleteState,
      {
        workspaceId: workspace.id,
        stateId: review.id,
        moveToStateId: done.id,
      },
      asOwner
    );
    expect(result.movedIssueIds).toEqual([issue.id]);

    const moved = await getIssueById(db, workspace.id, issue.id);
    expect(moved?.stateName).toBe("Done");
    expect(moved?.completedAt).toBeInstanceOf(Date);
    // Started stays as it was: the issue was already started.
    expect(moved?.startedAt?.getTime()).toBe(issue.startedAt?.getTime());
    const activity = await listIssueActivity(db, workspace.id, issue.id);
    expect(activity.at(-1)).toEqual(
      expect.objectContaining({
        type: "state_changed",
        data: { from: review.id, to: done.id, fromName: "In Review" },
      })
    );
    const names = (await workflow()).map((state) => state.name);
    expect(names).not.toContain("In Review");
    expect((await workflow()).map((state) => state.position)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
  });

  test("every category keeps a state, and moves stay inside the team", async () => {
    const { owner, workspace, asOwner, byName } = await setup();
    const todo = await byName("Todo");
    const backlog = await byName("Backlog");
    const lastUnstarted = await errorOf(
      call(
        appRouter.teams.deleteState,
        {
          workspaceId: workspace.id,
          stateId: todo.id,
          moveToStateId: backlog.id,
        },
        asOwner
      )
    );
    expect(lastUnstarted?.message).toContain("at least one unstarted state");

    const otherTeam = await createTeam(db, {
      workspaceId: workspace.id,
      key: "OPS",
      name: "Ops",
    });
    const [elsewhere] = await call(
      appRouter.teams.states,
      { workspaceId: workspace.id, teamId: otherTeam.id },
      { context: contextFor(owner) }
    );
    const review = await byName("In Review");
    const crossTeam = await errorOf(
      call(
        appRouter.teams.deleteState,
        {
          workspaceId: workspace.id,
          stateId: review.id,
          moveToStateId: elsewhere?.id ?? "",
        },
        asOwner
      )
    );
    expect(crossTeam?.code).toBe("BAD_REQUEST");
  });

  test("members can see the workflow but not change it", async () => {
    const { workspace, team, byName } = await setup();
    const member = await createUser("Member");
    await addMember(workspace.id, member.id);
    const asMember = { context: contextFor(member) };
    const seen = await call(
      appRouter.teams.workflow,
      { workspaceId: workspace.id, teamId: team.id },
      asMember
    );
    expect(seen).toHaveLength(7);
    const review = await byName("In Review");
    const refused = await errorOf(
      call(
        appRouter.teams.updateState,
        { workspaceId: workspace.id, stateId: review.id, name: "Mine" },
        asMember
      )
    );
    expect(refused?.code).toBe("FORBIDDEN");
  });
});
