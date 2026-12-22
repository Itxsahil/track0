import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call } from "@orpc/server";
import { z } from "zod";

import {
  createPublicApiHandler,
  PUBLIC_API_PREFIX,
  publicApiContext,
} from "../src/public-api";
import { appRouter } from "../src/routers/index";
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

/** Response bodies are unknown JSON; these read the parts a test needs. */
const keysOf = (body: unknown) =>
  z
    .array(z.object({ key: z.string() }))
    .parse(body)
    .map((row) => row.key);
const identifiersOf = (body: unknown) =>
  z
    .array(z.object({ identifier: z.string() }))
    .parse(body)
    .map((row) => row.identifier);
const messageOf = (body: unknown) =>
  z.object({ message: z.string() }).parse(body).message;

beforeAll(migrateFresh);
beforeEach(truncateAll);

const handler = createPublicApiHandler();

/** Sends a request through the public API the way the server does. */
async function request(
  method: string,
  path: string,
  secret?: string,
  body?: unknown
) {
  const raw = new Request(`http://track0.test${PUBLIC_API_PREFIX}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(secret ? { authorization: `Bearer ${secret}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const context = await publicApiContext(
    { db, publish: () => undefined },
    raw.headers
  );
  const result = await handler.handle(raw, {
    prefix: PUBLIC_API_PREFIX,
    context,
  });
  if (!result.matched) {
    throw new Error(`No route for ${method} ${path}`);
  }
  const { response } = result;
  return { status: response.status, body: await response.json() };
}

/** ENG and private SEC; the guest only belongs to OPS. */
async function setup() {
  const owner = await createUser("Ada Lovelace");
  const workspace = await createWorkspace(owner.id);
  const bob = await createUser("Bob Kahn");
  await addMember(workspace.id, bob.id);
  const guest = await createUser("Grace Hopper");
  await addMember(workspace.id, guest.id, "guest");
  const W = { workspaceId: workspace.id };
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
    { ...W, teamId: ops.id, userId: guest.id },
    { context: contextFor(owner) }
  );
  const key = async (who: typeof owner) =>
    (
      await call(
        appRouter.apiKeys.create,
        { ...W, name: "REST" },
        { context: contextFor(who) }
      )
    ).secret;
  return { owner, bob, ownerKey: await key(owner), memberKey: await key(bob) };
}

describe("REST routes", () => {
  test("whoami, then create, read, change and comment on an issue", async () => {
    const { ownerKey, bob } = await setup();

    const me = await request("GET", "/me", ownerKey);
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ user: { name: "Ada Lovelace" } });
    const { teams } = z
      .object({
        teams: z.array(
          z.object({
            key: z.string(),
            states: z.array(
              z.object({ name: z.string(), category: z.string() })
            ),
          })
        ),
      })
      .parse(me.body);
    expect(teams.map((team) => team.key)).toEqual(["ENG", "OPS", "SEC"]);
    expect(teams[0]?.states).toContainEqual({
      name: "In Progress",
      category: "started",
    });

    const created = await request("POST", "/issues", ownerKey, {
      team: "eng",
      title: "Checkout fails for EU customers",
      priority: "high",
      state: "Todo",
      assignee: "Bob Kahn",
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      identifier: "ENG-1",
      priority: 2,
      stateName: "Todo",
      assigneeId: bob.id,
    });

    const read = await request("GET", "/issues/eng-1", ownerKey);
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({
      title: "Checkout fails for EU customers",
    });

    const changed = await request("PATCH", "/issues/ENG-1", ownerKey, {
      state: "In Progress",
      assignee: null,
      dueDate: "2027-01-31",
    });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      stateName: "In Progress",
      assigneeId: null,
      dueDate: "2027-01-31",
    });

    const comment = await request("POST", "/issues/ENG-1/comments", ownerKey, {
      body: "Reproduced with a German card.",
    });
    expect(comment.status).toBe(201);
    const comments = await request("GET", "/issues/ENG-1/comments", ownerKey);
    expect(comments.body).toMatchObject([
      { body: "Reproduced with a German card." },
    ]);
  });

  test("listing takes TQL and a team key", async () => {
    const { ownerKey } = await setup();
    await request("POST", "/issues", ownerKey, {
      team: "ENG",
      title: "Urgent one",
      priority: "urgent",
    });
    await request("POST", "/issues", ownerKey, { team: "OPS", title: "Other" });
    const query = encodeURIComponent("priority:urgent is:open");
    const found = await request("GET", `/issues?query=${query}`, ownerKey);
    expect(found.status).toBe(200);
    expect(identifiersOf(found.body)).toEqual(["ENG-1"]);
    const ops = await request("GET", "/issues?team=OPS&limit=10", ownerKey);
    expect(identifiersOf(ops.body)).toEqual(["OPS-1"]);
    const typo = await request("GET", "/issues?query=label:bgu", ownerKey);
    expect(typo.status).toBe(400);
    expect(messageOf(typo.body)).toContain('No label "bgu"');
  });

  test("mistakes and access come back as the right status", async () => {
    const { ownerKey, memberKey } = await setup();
    await request("POST", "/issues", ownerKey, {
      team: "SEC",
      title: "Rotate the deploy key",
    });
    // No key at all.
    expect((await request("GET", "/me")).status).toBe(401);
    // A name that doesn't exist.
    const badState = await request("POST", "/issues", ownerKey, {
      team: "ENG",
      title: "x",
      state: "Doing",
    });
    expect(badState.status).toBe(400);
    expect(messageOf(badState.body)).toContain('No state "Doing"');
    expect((await request("GET", "/issues/ENG-99", ownerKey)).status).toBe(404);
    // Bob (a member) can't see the private team, through any route.
    expect((await request("GET", "/issues/SEC-1", memberKey)).status).toBe(404);
    const teams = await request("GET", "/teams", memberKey);
    expect(keysOf(teams.body)).toEqual(["ENG", "OPS"]);
    const intoSec = await request("POST", "/issues", memberKey, {
      team: "SEC",
      title: "Sneaky",
    });
    expect(intoSec.status).toBe(404);
  });

  test("the procedure routes still work, and the spec lists both", async () => {
    const { ownerKey } = await setup();
    await request("POST", "/issues", ownerKey, { team: "ENG", title: "One" });
    const me = await request("GET", "/me", ownerKey);
    const old = await request("POST", "/issues/get", ownerKey, {
      workspaceId: z.object({ workspaceId: z.string() }).parse(me.body)
        .workspaceId,
      identifier: "ENG-1",
    });
    expect(old.status).toBe(200);
    expect(old.body).toMatchObject({ title: "One" });
    const spec = await request("GET", "/spec.json");
    const { paths } = z
      .object({ paths: z.record(z.string(), z.unknown()) })
      .parse(spec.body);
    expect(Object.keys(paths)).toEqual(
      expect.arrayContaining([
        "/issues/{identifier}",
        "/issues/{identifier}/comments",
        "/issues",
        "/me",
        "/issues/get",
      ])
    );
  });
});
