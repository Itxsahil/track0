import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { issueEvent } from "@track0/db/schema/tracker";
import { asc, eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import {
  createIssue,
  getIssueByIdentifier,
  listIssues,
  updateIssue,
} from "../src/services/issues";
import { createTeam, DEFAULT_STATES } from "../src/services/teams";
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
  return { owner, workspace, team };
}

function stateNamed(
  team: Awaited<ReturnType<typeof createTeam>>,
  name: string
) {
  const state = team.states.find((candidate) => candidate.name === name);
  if (!state) {
    throw new Error(`No state named ${name}`);
  }
  return state;
}

async function expectORPCError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect(error instanceof ORPCError ? error.code : null).toBe(code);
}

describe("teams", () => {
  test("a new team gets the default workflow, in order", async () => {
    const { team } = await setup();
    expect(team.states.map((state) => state.name)).toEqual(
      DEFAULT_STATES.map((state) => state.name)
    );
    expect(team.issueSeq).toBe(0);
  });

  test("team keys are unique within a workspace", async () => {
    const { workspace } = await setup();
    await expectORPCError(
      createTeam(db, { workspaceId: workspace.id, key: "ENG", name: "Again" }),
      "CONFLICT"
    );
  });

  test("two workspaces can use the same team key", async () => {
    await setup();
    const other = await setup();
    expect(other.team.key).toBe("ENG");
  });
});

describe("issue numbering", () => {
  test("issues get consecutive numbers and an identifier", async () => {
    const { owner, workspace, team } = await setup();
    const base = {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
    };

    const first = await createIssue(db, { ...base, title: "First" });
    const second = await createIssue(db, { ...base, title: "Second" });

    expect(first.number).toBe(1);
    expect(first.identifier).toBe("ENG-1");
    expect(second.identifier).toBe("ENG-2");
  });

  test("concurrent creates never share a number", async () => {
    const { owner, workspace, team } = await setup();
    const created = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        createIssue(db, {
          workspaceId: workspace.id,
          teamId: team.id,
          actorId: owner.id,
          title: `Issue ${index}`,
        })
      )
    );
    const numbers = created.map((issue) => issue.number).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });

  test("each team counts on its own", async () => {
    const { owner, workspace, team } = await setup();
    const design = await createTeam(db, {
      workspaceId: workspace.id,
      key: "DES",
      name: "Design",
    });
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Eng issue",
    });
    const designIssue = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: design.id,
      actorId: owner.id,
      title: "Design issue",
    });
    expect(designIssue.identifier).toBe("DES-1");
  });
});

describe("issues", () => {
  test("a new issue starts in Backlog and logs a created event", async () => {
    const { owner, workspace, team } = await setup();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Hello",
    });
    expect(created.stateName).toBe("Backlog");

    const events = await db
      .select()
      .from(issueEvent)
      .where(eq(issueEvent.issueId, created.id));
    expect(events.map((event) => event.type)).toEqual(["created"]);
  });

  test("new issues go to the top of their column", async () => {
    const { owner, workspace, team } = await setup();
    const base = {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
    };
    await createIssue(db, { ...base, title: "Older" });
    await createIssue(db, { ...base, title: "Newer" });

    const listed = await listIssues(db, { workspaceId: workspace.id });
    expect(listed.map((issue) => issue.title)).toEqual(["Newer", "Older"]);
  });

  test("finds an issue by identifier, in any letter case", async () => {
    const { owner, workspace, team } = await setup();
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Find me",
    });
    const found = await getIssueByIdentifier(db, workspace.id, "eng-1");
    expect(found.title).toBe("Find me");
  });

  test("moving to Done records completion and the change", async () => {
    const { owner, workspace, team } = await setup();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Ship it",
    });

    const started = await updateIssue(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      actorId: owner.id,
      stateId: stateNamed(team, "In Progress").id,
    });
    expect(started.startedAt).not.toBeNull();
    expect(started.completedAt).toBeNull();

    const done = await updateIssue(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      actorId: owner.id,
      stateId: stateNamed(team, "Done").id,
      priority: 1,
    });
    expect(done.stateCategory).toBe("completed");
    expect(done.completedAt).not.toBeNull();
    expect(done.startedAt).toEqual(started.startedAt);
    expect(done.priority).toBe(1);

    const events = await db
      .select({ type: issueEvent.type, data: issueEvent.data })
      .from(issueEvent)
      .where(eq(issueEvent.issueId, created.id))
      .orderBy(asc(issueEvent.createdAt));
    expect(events.map((event) => event.type)).toEqual([
      "created",
      "state_changed",
      "priority_changed",
      "state_changed",
    ]);
  });

  test("an update that changes nothing logs nothing", async () => {
    const { owner, workspace, team } = await setup();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Same",
    });
    await updateIssue(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      actorId: owner.id,
      title: "Same",
    });
    const events = await db
      .select()
      .from(issueEvent)
      .where(eq(issueEvent.issueId, created.id));
    expect(events).toHaveLength(1);
  });

  test("only workspace members can be assigned", async () => {
    const { owner, workspace, team } = await setup();
    const outsider = await createUser("Outsider");
    await expectORPCError(
      createIssue(db, {
        workspaceId: workspace.id,
        teamId: team.id,
        actorId: owner.id,
        title: "Nope",
        assigneeId: outsider.id,
      }),
      "BAD_REQUEST"
    );
  });

  test("a state from another team is rejected", async () => {
    const { owner, workspace, team } = await setup();
    const design = await createTeam(db, {
      workspaceId: workspace.id,
      key: "DES",
      name: "Design",
    });
    await expectORPCError(
      createIssue(db, {
        workspaceId: workspace.id,
        teamId: team.id,
        actorId: owner.id,
        title: "Wrong state",
        stateId: stateNamed(design, "Todo").id,
      }),
      "BAD_REQUEST"
    );
  });
});

describe("workspace isolation", () => {
  test("a team from another workspace can't be used", async () => {
    const mine = await setup();
    const theirs = await setup();
    await expectORPCError(
      createIssue(db, {
        workspaceId: mine.workspace.id,
        teamId: theirs.team.id,
        actorId: mine.owner.id,
        title: "Sneaky",
      }),
      "NOT_FOUND"
    );
  });

  test("lists and lookups only see the caller's workspace", async () => {
    const mine = await setup();
    const theirs = await setup();
    await createIssue(db, {
      workspaceId: theirs.workspace.id,
      teamId: theirs.team.id,
      actorId: theirs.owner.id,
      title: "Theirs",
    });

    expect(await listIssues(db, { workspaceId: mine.workspace.id })).toEqual(
      []
    );
    await expectORPCError(
      getIssueByIdentifier(db, mine.workspace.id, "ENG-1"),
      "NOT_FOUND"
    );
  });
});

describe("API access", () => {
  test("signed-out calls are rejected", async () => {
    const { workspace } = await setup();
    await expectORPCError(
      call(
        appRouter.teams.list,
        { workspaceId: workspace.id },
        { context: contextFor(null) }
      ),
      "UNAUTHORIZED"
    );
  });

  test("non-members can't see a workspace", async () => {
    const { workspace } = await setup();
    const outsider = await createUser("Outsider");
    await expectORPCError(
      call(
        appRouter.issues.list,
        { workspaceId: workspace.id },
        { context: contextFor(outsider) }
      ),
      "NOT_FOUND"
    );
  });

  test("members can create and list issues through the API", async () => {
    const { workspace, team } = await setup();
    const teammate = await createUser("Teammate");
    await addMember(workspace.id, teammate.id);
    const context = { context: contextFor(teammate) };

    const created = await call(
      appRouter.issues.create,
      { workspaceId: workspace.id, teamId: team.id, title: "Via API" },
      context
    );
    expect(created.identifier).toBe("ENG-1");
    expect(created.creatorId).toBe(teammate.id);

    const listed = await call(
      appRouter.issues.list,
      { workspaceId: workspace.id },
      context
    );
    expect(listed.map((issue) => issue.identifier)).toEqual(["ENG-1"]);
  });

  test("team keys are upper-cased and validated", async () => {
    const { owner, workspace } = await setup();
    const context = { context: contextFor(owner) };
    const created = await call(
      appRouter.teams.create,
      { workspaceId: workspace.id, key: "ops", name: "Operations" },
      context
    );
    expect(created.key).toBe("OPS");

    await expectORPCError(
      call(
        appRouter.teams.create,
        { workspaceId: workspace.id, key: "9X", name: "Bad key" },
        context
      ),
      "BAD_REQUEST"
    );
  });

  test("a team keeps the time zone it's made with; unknown ones are refused", async () => {
    const { owner, workspace } = await setup();
    const context = { context: contextFor(owner) };
    const india = await call(
      appRouter.teams.create,
      {
        workspaceId: workspace.id,
        key: "BLR",
        name: "Bengaluru",
        timeZone: "Asia/Kolkata",
      },
      context
    );
    expect(india.timeZone).toBe("Asia/Kolkata");
    const plain = await call(
      appRouter.teams.create,
      { workspaceId: workspace.id, key: "API", name: "Made by a script" },
      context
    );
    expect(plain.timeZone).toBe("UTC");
    await expectORPCError(
      call(
        appRouter.teams.create,
        {
          workspaceId: workspace.id,
          key: "MARS",
          name: "Mars",
          timeZone: "Mars/Olympus_Mons",
        },
        context
      ),
      "BAD_REQUEST"
    );
  });
});
