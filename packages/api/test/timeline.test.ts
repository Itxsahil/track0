import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import { createMilestone, createProject } from "../src/services/projects";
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

describe("roadmap", () => {
  test("projects with their milestones, by team, only what the caller can see", async () => {
    const owner = await createUser("Olive Owner");
    const workspace = await createWorkspace(owner.id);
    const member = await createUser("Max Member");
    await addMember(workspace.id, member.id);
    const guest = await createUser("Gail Guest");
    await addMember(workspace.id, guest.id, "guest");
    const W = { workspaceId: workspace.id };
    const eng = await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
    const ops = await createTeam(db, { ...W, key: "OPS", name: "Ops" });
    const sec = await createTeam(db, {
      ...W,
      key: "SEC",
      name: "Security",
      private: true,
      creatorId: owner.id,
    });
    const launch = await createProject(db, {
      ...W,
      name: "Launch",
      teamIds: [eng.id],
      startDate: "2027-01-04",
      targetDate: "2027-02-26",
    });
    await createProject(db, { ...W, name: "Runbooks", teamIds: [ops.id] });
    await createProject(db, { ...W, name: "Audit", teamIds: [sec.id] });
    await createMilestone(db, {
      ...W,
      projectId: launch.id,
      name: "Beta",
      targetDate: "2027-01-29",
    });
    await createMilestone(db, {
      ...W,
      projectId: launch.id,
      name: "GA",
      targetDate: "2027-02-26",
    });

    const all = await call(appRouter.projects.timeline, W, {
      context: contextFor(owner),
    });
    expect(all.projects.map((row) => row.name).sort()).toEqual([
      "Audit",
      "Launch",
      "Runbooks",
    ]);
    expect(all.milestones.map((row) => [row.name, row.targetDate])).toEqual([
      ["Beta", "2027-01-29"],
      ["GA", "2027-02-26"],
    ]);
    expect(all.projects.find((row) => row.name === "Launch")).toMatchObject({
      startDate: "2027-01-04",
      targetDate: "2027-02-26",
    });

    const engOnly = await call(
      appRouter.projects.timeline,
      { ...W, teamId: eng.id },
      { context: contextFor(owner) }
    );
    expect(engOnly.projects.map((row) => row.name)).toEqual(["Launch"]);

    const asMember = await call(appRouter.projects.timeline, W, {
      context: contextFor(member),
    });
    expect(asMember.projects.map((row) => row.name).sort()).toEqual([
      "Launch",
      "Runbooks",
    ]);

    const error = await call(appRouter.projects.timeline, W, {
      context: contextFor(guest),
    }).catch((thrown: unknown) => thrown);
    expect(error instanceof ORPCError && error.code).toBe("FORBIDDEN");
  });
});
