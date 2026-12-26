import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call } from "@orpc/server";

import { loadTeamAccess } from "../src/access";
import type { RealtimeEvent } from "../src/realtime";
import {
  canReceive,
  resolveAudience,
  wireEvent,
} from "../src/realtime-audience";
import { appRouter } from "../src/routers/index";
import { createIssue } from "../src/services/issues";
import { createLabel } from "../src/services/labels";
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

/** ENG public, SEC private (owner only), OPS public with the guest in it. */
async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const member = await createUser("Member");
  await addMember(workspace.id, member.id);
  const guest = await createUser("Guest");
  await addMember(workspace.id, guest.id, "guest");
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
    { context: contextFor(owner) }
  );
  const people = {
    owner: {
      id: owner.id,
      access: await loadTeamAccess(db, workspace.id, owner.id, "owner"),
    },
    member: {
      id: member.id,
      access: await loadTeamAccess(db, workspace.id, member.id, "member"),
    },
    guest: {
      id: guest.id,
      access: await loadTeamAccess(db, workspace.id, guest.id, "guest"),
    },
  };
  const issue = (teamId: string) =>
    createIssue(db, { ...W, teamId, actorId: owner.id, title: "Something" });
  return { W, owner, people, eng, sec, ops, issue };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Which of owner, member and guest get the event. */
async function receivers({ W, people }: Setup, published: RealtimeEvent) {
  const audience = await resolveAudience(db, W.workspaceId, published);
  return Object.entries(people)
    .filter(([, person]) => canReceive(audience, person.id, person.access))
    .map(([name]) => name);
}

const event = (entity: RealtimeEvent["entity"], id: string, extra = {}) =>
  ({ entity, action: "updated", id, actorId: null, ...extra }) as const;

describe("who receives which realtime events", () => {
  test("issues and comments go to people who can see the team", async () => {
    const world = await setup();
    const [secIssue, opsIssue, engIssue] = await Promise.all([
      world.issue(world.sec.id),
      world.issue(world.ops.id),
      world.issue(world.eng.id),
    ]);
    expect(await receivers(world, event("issue", secIssue.id))).toEqual([
      "owner",
    ]);
    expect(await receivers(world, event("issue", opsIssue.id))).toEqual([
      "owner",
      "member",
      "guest",
    ]);
    expect(await receivers(world, event("issue", engIssue.id))).toEqual([
      "owner",
      "member",
    ]);
    expect(
      await receivers(
        world,
        event("comment", "00000000-0000-0000-0000-000000000000", {
          issueId: secIssue.id,
        })
      )
    ).toEqual(["owner"]);
    expect(await receivers(world, event("team", world.sec.id))).toEqual([
      "owner",
    ]);
  });

  test("people who lose sight of a team are told", async () => {
    const world = await setup();
    const { W, owner, people, eng, ops } = world;
    const { events, publish } = recordingPublish();
    const asOwner = { context: contextFor(owner, publish) };
    /** Everyone reached by what was published since the last call. */
    const told = async () => {
      const reached = await Promise.all(
        events.splice(0).map((entry) => receivers(world, entry.event))
      );
      return [...new Set(reached.flat())].sort();
    };

    await call(
      appRouter.teams.removeMember,
      { ...W, teamId: ops.id, userId: people.guest.id },
      asOwner
    );
    people.guest.access = await loadTeamAccess(
      db,
      W.workspaceId,
      people.guest.id,
      "guest"
    );
    expect(await told()).toContain("guest");

    await call(
      appRouter.teams.setPrivate,
      { ...W, teamId: eng.id, private: true },
      asOwner
    );
    people.member.access = await loadTeamAccess(
      db,
      W.workspaceId,
      people.member.id,
      "member"
    );
    expect(await told()).toContain("member");
  });

  test("labels, private views, projects and inboxes", async () => {
    const world = await setup();
    const { W, owner } = world;
    const [shared, secret] = await Promise.all([
      createLabel(db, { ...W, name: "Bug", color: "#ef4444" }),
      createLabel(db, {
        ...W,
        name: "Incident",
        color: "#f97316",
        teamId: world.sec.id,
      }),
    ]);
    expect(await receivers(world, event("label", shared.id))).toEqual([
      "owner",
      "member",
      "guest",
    ]);
    expect(await receivers(world, event("label", secret.id))).toEqual([
      "owner",
    ]);
    const [privateView, sharedView] = await Promise.all([
      call(
        appRouter.views.create,
        { ...W, name: "Mine", query: "", shared: false },
        { context: contextFor(owner) }
      ),
      call(
        appRouter.views.create,
        { ...W, name: "Everyone's", query: "", shared: true },
        { context: contextFor(owner) }
      ),
    ]);
    expect(await receivers(world, event("view", privateView.id))).toEqual([
      "owner",
    ]);
    expect(await receivers(world, event("view", sharedView.id))).toEqual([
      "owner",
      "member",
      "guest",
    ]);
    expect(
      await receivers(
        world,
        event("project", "00000000-0000-0000-0000-000000000000")
      )
    ).toEqual(["owner", "member"]);
    expect(
      await receivers(
        world,
        event("notification", "00000000-0000-0000-0000-000000000000", {
          recipientIds: [world.people.member.id],
        })
      )
    ).toEqual(["member"]);
    expect(
      await receivers(
        world,
        event("notification", "00000000-0000-0000-0000-000000000000")
      )
    ).toEqual([]);
  });

  test("deleted things use the hint, or go to everyone but guests", async () => {
    const world = await setup();
    const gone = "00000000-0000-0000-0000-000000000000";
    expect(
      await receivers(world, event("label", gone, { teamId: world.sec.id }))
    ).toEqual(["owner"]);
    expect(
      await receivers(world, event("label", gone, { teamId: null }))
    ).toEqual(["owner", "member", "guest"]);
    expect(await receivers(world, event("cycle", gone))).toEqual([
      "owner",
      "member",
    ]);
  });

  test("routing hints never reach the client", () => {
    const sent = JSON.parse(
      wireEvent({
        entity: "issue",
        action: "updated",
        id: "1",
        actorId: null,
        teamId: "team",
        recipientIds: ["someone"],
      })
    );
    expect(sent).toEqual({
      entity: "issue",
      action: "updated",
      id: "1",
      actorId: null,
    });
  });
});
