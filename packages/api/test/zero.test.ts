import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call } from "@orpc/server";
import { zeroDrizzle } from "@rocicorp/zero/server/adapters/drizzle";
import { member } from "@track0/db/schema/auth";
import { queries, schema } from "@track0/zero";
import { and, eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import { createTeam } from "../src/services/teams";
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

  test("name the user they were issued to until they expire", () => {
    const now = Date.now();
    const { token, expiresAt } = createZeroToken(key, "user-1", now);
    expect(expiresAt).toBe(now + ZERO_TOKEN_TTL_MS);
    expect(verifyZeroToken(key, token, now)).toBe("user-1");
    expect(verifyZeroToken(key, token, expiresAt)).toBeNull();
  });

  test("are refused when forged or signed with another key", () => {
    const { token } = createZeroToken(key, "user-1");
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
