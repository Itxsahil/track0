import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { apiKey } from "@track0/db/schema/tracker";
import { eq } from "drizzle-orm";

import {
  createPublicApiHandler,
  PUBLIC_API_PREFIX,
  publicApiContext,
} from "../src/public-api";
import { appRouter } from "../src/routers/index";
import { authenticateApiKey, hashApiKey } from "../src/services/api-keys";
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

const handler = createPublicApiHandler();

/** Sends a request through the public API the way the server does. */
async function request(
  path: string,
  init: { body?: unknown; headers?: Record<string, string>; method?: string }
) {
  const raw = new Request(`http://track0.test${PUBLIC_API_PREFIX}${path}`, {
    method: init.method ?? "POST",
    headers: { "content-type": "application/json", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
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
    throw new Error(`No route for ${path}`);
  }
  return result.response;
}

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const create = (who: typeof owner, name = "CI") =>
    call(
      appRouter.apiKeys.create,
      { workspaceId: workspace.id, name },
      { context: contextFor(who) }
    );
  return { owner, workspace, create };
}

describe("API keys", () => {
  test("a key is shown once and only its hash is stored", async () => {
    const { owner, workspace, create } = await setup();
    const created = await create(owner);
    expect(created.secret.startsWith("t0_")).toBe(true);
    expect(created.prefix).toBe(created.secret.slice(0, 11));

    const [stored] = await db
      .select()
      .from(apiKey)
      .where(eq(apiKey.id, created.id));
    expect(stored?.keyHash).toBe(hashApiKey(created.secret));
    expect(JSON.stringify(stored)).not.toContain(created.secret);

    const listed = await call(
      appRouter.apiKeys.list,
      { workspaceId: workspace.id },
      { context: contextFor(owner) }
    );
    expect(listed.map((row) => row.name)).toEqual(["CI"]);
    expect(JSON.stringify(listed)).not.toContain(created.secret);
  });

  test("revoked and unknown keys don't sign in", async () => {
    const { owner, workspace, create } = await setup();
    const created = await create(owner);
    const identity = await authenticateApiKey(db, created.secret);
    expect(identity?.session.user.id).toBe(owner.id);
    expect(identity?.apiKey.workspaceId).toBe(workspace.id);

    await call(
      appRouter.apiKeys.revoke,
      { workspaceId: workspace.id, id: created.id },
      { context: contextFor(owner) }
    );
    expect(await authenticateApiKey(db, created.secret)).toBeNull();
    expect(await authenticateApiKey(db, "t0_not-a-key")).toBeNull();
  });

  test("members manage their own keys; admins can see and revoke all", async () => {
    const { owner, workspace, create } = await setup();
    const member = await createUser("Member");
    await addMember(workspace.id, member.id);
    const ownersKey = await create(owner, "Owner's");
    const membersKey = await create(member, "Member's");

    const memberList = await call(
      appRouter.apiKeys.list,
      { workspaceId: workspace.id },
      { context: contextFor(member) }
    );
    expect(memberList.map((row) => row.name)).toEqual(["Member's"]);

    const attempt = await call(
      appRouter.apiKeys.revoke,
      { workspaceId: workspace.id, id: ownersKey.id },
      { context: contextFor(member) }
    ).then(
      () => null,
      (error: unknown) => error
    );
    expect(attempt instanceof ORPCError ? attempt.code : null).toBe(
      "NOT_FOUND"
    );

    const ownerList = await call(
      appRouter.apiKeys.list,
      { workspaceId: workspace.id },
      { context: contextFor(owner) }
    );
    expect(ownerList.map((row) => row.name).sort()).toEqual([
      "Member's",
      "Owner's",
    ]);
    await call(
      appRouter.apiKeys.revoke,
      { workspaceId: workspace.id, id: membersKey.id },
      { context: contextFor(owner) }
    );
    expect(await authenticateApiKey(db, membersKey.secret)).toBeNull();
  });
});

describe("public API", () => {
  test("needs an API key; a session cookie isn't enough", async () => {
    const { workspace } = await setup();
    const anonymous = await request("/teams/list", {
      body: { workspaceId: workspace.id },
    });
    expect(anonymous.status).toBe(401);
    const withCookie = await request("/teams/list", {
      body: { workspaceId: workspace.id },
      headers: { cookie: "better-auth.session_token=anything" },
    });
    expect(withCookie.status).toBe(401);
  });

  test("a key works in its workspace and acts as its owner", async () => {
    const { owner, workspace, create } = await setup();
    const { secret } = await create(owner);
    const teams = await request("/teams/list", {
      body: { workspaceId: workspace.id },
      headers: bearer(secret),
    });
    expect(teams.status).toBe(200);
    const [eng] = (await teams.json()) as { id: string; key: string }[];
    expect(eng?.key).toBe("ENG");

    const created = await request("/issues/create", {
      body: { workspaceId: workspace.id, teamId: eng?.id, title: "From CI" },
      headers: bearer(secret),
    });
    expect(created.status).toBe(200);
    const issue = (await created.json()) as {
      creatorId: string;
      identifier: string;
    };
    expect(issue.identifier).toBe("ENG-1");
    expect(issue.creatorId).toBe(owner.id);

    const [row] = await db
      .select({ lastUsedAt: apiKey.lastUsedAt })
      .from(apiKey)
      .where(eq(apiKey.keyHash, hashApiKey(secret)));
    expect(row?.lastUsedAt).toBeInstanceOf(Date);
  });

  test("a key can't reach another workspace, even one its owner is in", async () => {
    const { owner, create } = await setup();
    const other = await createWorkspace(owner.id, "Other");
    const { secret } = await create(owner);
    const response = await request("/teams/list", {
      body: { workspaceId: other.id },
      headers: bearer(secret),
    });
    expect(response.status).toBe(404);
  });

  test("a key can't create or revoke keys", async () => {
    const { owner, workspace, create } = await setup();
    const { secret, id } = await create(owner);
    const minted = await request("/apiKeys/create", {
      body: { workspaceId: workspace.id, name: "Another" },
      headers: bearer(secret),
    });
    expect(minted.status).toBe(403);
    const revoked = await request("/apiKeys/revoke", {
      body: { workspaceId: workspace.id, id },
      headers: bearer(secret),
    });
    expect(revoked.status).toBe(403);
  });

  test("serves an OpenAPI spec with bearer auth", async () => {
    const response = await request("/spec.json", { method: "GET" });
    expect(response.status).toBe(200);
    const spec = (await response.json()) as {
      components: { securitySchemes: Record<string, unknown> };
      info: { title: string };
      paths: Record<string, unknown>;
    };
    expect(spec.info.title).toBe("track0 API");
    expect(Object.keys(spec.paths)).toContain("/issues/create");
    expect(spec.components.securitySchemes.apiKey).toEqual({
      type: "http",
      scheme: "bearer",
    });
  });
});
