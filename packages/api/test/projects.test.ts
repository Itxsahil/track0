import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import {
  createIssue,
  listIssueActivity,
  listIssues,
  updateIssue,
} from "../src/services/issues";
import {
  createMilestone,
  createProject,
  deleteMilestone,
  deleteProject,
  getProject,
  listProjects,
  updateProject,
} from "../src/services/projects";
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

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const eng = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const des = await createTeam(db, {
    workspaceId: workspace.id,
    key: "DES",
    name: "Design",
  });
  const ops = await createTeam(db, {
    workspaceId: workspace.id,
    key: "OPS",
    name: "Operations",
  });
  const state = (team: typeof eng, name: string) => {
    const found = team.states.find((candidate) => candidate.name === name);
    if (!found) {
      throw new Error(`No state named ${name}`);
    }
    return found;
  };
  const issue = (
    team: typeof eng,
    title: string,
    extra: { stateId?: string; projectId?: string; milestoneId?: string } = {}
  ) =>
    createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title,
      ...extra,
    });
  return { owner, workspace, eng, des, ops, state, issue };
}

async function expectORPCError(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ORPCError);
  expect(error instanceof ORPCError ? error.code : null).toBe(code);
}

describe("projects", () => {
  test("a project spans teams and counts its issues' progress", async () => {
    const { owner, workspace, eng, des, state, issue } = await setup();
    const launch = await createProject(db, {
      workspaceId: workspace.id,
      name: "Launch",
      teamIds: [eng.id, des.id],
      leadId: owner.id,
      targetDate: "2027-03-01",
    });
    expect(new Set(launch.teamIds)).toEqual(new Set([eng.id, des.id]));
    expect(launch.status).toBe("planned");

    await issue(eng, "API", {
      projectId: launch.id,
      stateId: state(eng, "Done").id,
    });
    await issue(des, "Mockups", {
      projectId: launch.id,
      stateId: state(des, "In Progress").id,
    });
    await issue(eng, "Docs", { projectId: launch.id });

    const [listed] = await listProjects(db, { workspaceId: workspace.id });
    expect(listed?.issueCount).toBe(3);
    expect(listed?.completedCount).toBe(1);
    expect(listed?.startedCount).toBe(1);

    const forDesign = await listProjects(db, {
      workspaceId: workspace.id,
      teamId: des.id,
    });
    expect(forDesign).toHaveLength(1);
  });

  test("only issues of the project's teams can join it", async () => {
    const { owner, workspace, eng, ops, issue } = await setup();
    const launch = await createProject(db, {
      workspaceId: workspace.id,
      name: "Launch",
      teamIds: [eng.id],
    });
    const outsider = await issue(ops, "Unrelated");
    await expectORPCError(
      updateIssue(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: outsider.id,
        projectId: launch.id,
      }),
      "BAD_REQUEST"
    );
    await expectORPCError(
      issue(ops, "Also unrelated", { projectId: launch.id }),
      "BAD_REQUEST"
    );
  });

  test("milestones belong to one project, and changing project drops them", async () => {
    const { owner, workspace, eng, issue } = await setup();
    const launch = await createProject(db, {
      workspaceId: workspace.id,
      name: "Launch",
      teamIds: [eng.id],
    });
    const other = await createProject(db, {
      workspaceId: workspace.id,
      name: "Other",
      teamIds: [eng.id],
    });
    const beta = await createMilestone(db, {
      workspaceId: workspace.id,
      projectId: launch.id,
      name: "Beta",
      targetDate: "2027-02-01",
    });
    const ga = await createMilestone(db, {
      workspaceId: workspace.id,
      projectId: launch.id,
      name: "GA",
    });
    const project = await getProject(db, workspace.id, launch.id);
    expect(project.milestones.map((row) => row.name)).toEqual(["Beta", "GA"]);

    const created = await issue(eng, "Ship it", {
      projectId: launch.id,
      milestoneId: beta.id,
    });
    expect(created.milestoneId).toBe(beta.id);

    const moved = await updateIssue(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: created.id,
      milestoneId: ga.id,
    });
    expect(moved.milestoneId).toBe(ga.id);

    // A milestone from another project is refused.
    const otherMilestone = await createMilestone(db, {
      workspaceId: workspace.id,
      projectId: other.id,
      name: "Elsewhere",
    });
    await expectORPCError(
      updateIssue(db, {
        workspaceId: workspace.id,
        actorId: owner.id,
        issueId: created.id,
        milestoneId: otherMilestone.id,
      }),
      "BAD_REQUEST"
    );

    const switched = await updateIssue(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      issueId: created.id,
      projectId: other.id,
    });
    expect(switched.projectId).toBe(other.id);
    expect(switched.milestoneId).toBeNull();
    const types = (await listIssueActivity(db, workspace.id, created.id)).map(
      (event) => event.type
    );
    expect(types.slice(0, 2)).toEqual(["created", "milestone_changed"]);
    // The switch logs two events in one transaction; they share a time, so
    // their order between themselves isn't fixed.
    expect(types.slice(2).sort()).toEqual([
      "milestone_changed",
      "project_changed",
    ]);
  });

  test("status sets completed and canceled times; dates must be in order", async () => {
    const { workspace, eng } = await setup();
    const launch = await createProject(db, {
      workspaceId: workspace.id,
      name: "Launch",
      teamIds: [eng.id],
    });
    const done = await updateProject(db, {
      workspaceId: workspace.id,
      projectId: launch.id,
      status: "completed",
    });
    expect(done.completedAt).not.toBeNull();
    const reopened = await updateProject(db, {
      workspaceId: workspace.id,
      projectId: launch.id,
      status: "started",
    });
    expect(reopened.completedAt).toBeNull();

    await expectORPCError(
      updateProject(db, {
        workspaceId: workspace.id,
        projectId: launch.id,
        startDate: "2027-05-01",
        targetDate: "2027-04-01",
      }),
      "BAD_REQUEST"
    );
  });

  test("a team with issues in the project can't be removed from it", async () => {
    const { workspace, eng, des, issue } = await setup();
    const launch = await createProject(db, {
      workspaceId: workspace.id,
      name: "Launch",
      teamIds: [eng.id, des.id],
    });
    await issue(des, "Mockups", { projectId: launch.id });
    await expectORPCError(
      updateProject(db, {
        workspaceId: workspace.id,
        projectId: launch.id,
        teamIds: [eng.id],
      }),
      "BAD_REQUEST"
    );
    const kept = await updateProject(db, {
      workspaceId: workspace.id,
      projectId: launch.id,
      teamIds: [des.id],
    });
    expect(kept.teamIds).toEqual([des.id]);
  });

  test("deleting a milestone or project keeps the issues and logs it", async () => {
    const { owner, workspace, eng, issue } = await setup();
    const launch = await createProject(db, {
      workspaceId: workspace.id,
      name: "Launch",
      teamIds: [eng.id],
    });
    const beta = await createMilestone(db, {
      workspaceId: workspace.id,
      projectId: launch.id,
      name: "Beta",
    });
    const created = await issue(eng, "Keep me", {
      projectId: launch.id,
      milestoneId: beta.id,
    });
    await deleteMilestone(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      milestoneId: beta.id,
    });
    await deleteProject(db, {
      workspaceId: workspace.id,
      actorId: owner.id,
      projectId: launch.id,
    });
    const [left] = await listIssues(db, {
      workspaceId: workspace.id,
      projectId: null,
    });
    expect(left?.id).toBe(created.id);
    expect(left?.milestoneId).toBeNull();
    const types = (await listIssueActivity(db, workspace.id, created.id)).map(
      (event) => event.type
    );
    expect(types.slice(-2)).toEqual(["milestone_changed", "project_changed"]);
  });

  test("leads must be members, and other workspaces can't reach projects", async () => {
    const { workspace, eng } = await setup();
    const stranger = await createUser("Stranger");
    await expectORPCError(
      createProject(db, {
        workspaceId: workspace.id,
        name: "Launch",
        teamIds: [eng.id],
        leadId: stranger.id,
      }),
      "BAD_REQUEST"
    );
    const launch = await createProject(db, {
      workspaceId: workspace.id,
      name: "Launch",
      teamIds: [eng.id],
    });
    await expectORPCError(
      call(
        appRouter.projects.get,
        { workspaceId: workspace.id, projectId: launch.id },
        { context: contextFor(stranger) }
      ),
      "NOT_FOUND"
    );
    const theirs = await createWorkspace(stranger.id, "Theirs");
    await expectORPCError(
      call(
        appRouter.projects.get,
        { workspaceId: theirs.id, projectId: launch.id },
        { context: contextFor(stranger) }
      ),
      "NOT_FOUND"
    );
    // A team from another workspace can't be added.
    const theirTeam = await createTeam(db, {
      workspaceId: theirs.id,
      key: "THR",
      name: "Theirs",
    });
    await expectORPCError(
      updateProject(db, {
        workspaceId: workspace.id,
        projectId: launch.id,
        teamIds: [eng.id, theirTeam.id],
      }),
      "NOT_FOUND"
    );
    await addMember(workspace.id, stranger.id);
    const visible = await call(
      appRouter.projects.list,
      { workspaceId: workspace.id },
      { context: contextFor(stranger) }
    );
    expect(visible).toHaveLength(1);
  });
});
