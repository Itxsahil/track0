import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { createAuth } from "@track0/auth";
import type { MembersChange } from "@track0/auth/audit";
import { CLIENT_IP_HEADER } from "@track0/auth/audit";
import { createMemoryMailer } from "@track0/email";
import { z } from "zod";

import { appRouter } from "../src/routers/index";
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

const request = { ip: "203.0.113.7", userAgent: "audit-test" };

async function setup() {
  const owner = await createUser("Ada Lovelace");
  const workspace = await createWorkspace(owner.id);
  const bob = await createUser("Bob Kahn");
  await addMember(workspace.id, bob.id);
  const W = { workspaceId: workspace.id };
  const as = {
    owner: { context: { ...contextFor(owner), request } },
    bob: { context: contextFor(bob) },
  };
  return { owner, bob, workspace, W, as };
}

const actions = (entries: { action: string }[]) =>
  entries.map((entry) => entry.action);

describe("audit log", () => {
  test("records settings changes with who, what and where", async () => {
    const { W, as, bob } = await setup();
    const team = await call(
      appRouter.teams.create,
      { ...W, name: "Security", key: "SEC", private: true },
      as.owner
    );
    await call(
      appRouter.teams.addMember,
      { ...W, teamId: team.id, userId: bob.id },
      as.owner
    );
    await call(
      appRouter.teams.setPrivate,
      { ...W, teamId: team.id, private: false },
      as.owner
    );
    const label = await call(
      appRouter.labels.create,
      { ...W, name: "Incident", color: "#ef4444" },
      as.owner
    );
    await call(appRouter.labels.delete, { ...W, labelId: label.id }, as.owner);
    const key = await call(
      appRouter.apiKeys.create,
      { ...W, name: "CI" },
      as.owner
    );
    await call(appRouter.apiKeys.revoke, { ...W, id: key.id }, as.owner);

    const log = await call(appRouter.auditLog.list, W, as.owner);
    expect(actions(log.entries)).toEqual([
      "api_key.revoked",
      "api_key.created",
      "label.deleted",
      "label.created",
      "team.privacy_changed",
      "team.member_added",
      "team.created",
    ]);
    expect(log.entries.at(-1)).toMatchObject({
      actorName: "Ada Lovelace",
      targetType: "team",
      targetName: "Security (SEC)",
      data: { private: true },
      ip: "203.0.113.7",
      userAgent: "audit-test",
    });
    expect(log.entries[5]?.data).toMatchObject({
      member: expect.stringContaining("Bob Kahn"),
    });
    // The key's secret never goes in the log, only its name and prefix.
    expect(JSON.stringify(log)).not.toContain(key.secret);
    expect(log.entries[0]?.targetName).toBe(`CI (${key.prefix}…)`);
  });

  test("filters by area and person, and pages with a cursor", async () => {
    const { W, as } = await setup();
    await Promise.all([
      ...["One", "Two", "Three"].map((name) =>
        call(
          appRouter.labels.create,
          { ...W, name, color: "#22c55e" },
          as.owner
        )
      ),
      call(appRouter.teams.create, { ...W, name: "Ops", key: "OPS" }, as.owner),
    ]);
    const labels = await call(
      appRouter.auditLog.list,
      { ...W, area: "label" },
      as.owner
    );
    expect(labels.entries.map((entry) => entry.targetName).sort()).toEqual([
      "One",
      "Three",
      "Two",
    ]);
    const everything = await call(appRouter.auditLog.list, W, as.owner);
    expect(everything.entries).toHaveLength(4);
    const first = await call(
      appRouter.auditLog.list,
      { ...W, limit: 3 },
      as.owner
    );
    expect(first.entries).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const second = await call(
      appRouter.auditLog.list,
      { ...W, limit: 3, cursor: first.nextCursor ?? "" },
      as.owner
    );
    expect(second.nextCursor).toBeNull();
    // The pages add up to the whole log, in the same order, nothing twice.
    expect(
      [...first.entries, ...second.entries].map((entry) => entry.id)
    ).toEqual(everything.entries.map((entry) => entry.id));
    const nobody = await call(
      appRouter.auditLog.list,
      { ...W, actorId: "someone-else" },
      as.owner
    );
    expect(nobody.entries).toEqual([]);
  });

  test("changes made with an API key say so", async () => {
    const { W, owner, as } = await setup();
    const key = await call(
      appRouter.apiKeys.create,
      { ...W, name: "Deploy bot" },
      as.owner
    );
    await call(
      appRouter.labels.create,
      { ...W, name: "From CI", color: "#3b82f6" },
      {
        context: {
          ...contextFor(owner),
          apiKey: { id: key.id, workspaceId: W.workspaceId },
        },
      }
    );
    const log = await call(appRouter.auditLog.list, W, as.owner);
    expect(log.entries[0]).toMatchObject({
      action: "label.created",
      actorName: "Ada Lovelace",
      apiKeyName: "Deploy bot",
      apiKeyPrefix: key.prefix,
    });
  });

  test("only owners and admins can read it", async () => {
    const { W, as } = await setup();
    const error = await call(appRouter.auditLog.list, W, as.bob).then(
      () => null,
      (caught: unknown) => caught
    );
    expect(error instanceof ORPCError && error.code).toBe("FORBIDDEN");
  });
});

describe("audit log for members, through Better Auth", () => {
  const changes: MembersChange[] = [];
  const mailbox = createMemoryMailer();
  const auth = createAuth(
    {
      BETTER_AUTH_SECRET: "an-audit-test-secret-that-is-long-enough",
      BETTER_AUTH_URL: "http://localhost:3000",
      CORS_ORIGIN: "http://localhost:3001",
    },
    db,
    mailbox,
    [],
    (change) => changes.push(change)
  );

  /** A new account, signed in with an email code, as everyone signs up. */
  async function signUp(name: string) {
    const email = `${name.toLowerCase()}-${crypto.randomUUID()}@example.com`;
    await auth.api.sendVerificationOTP({ body: { email, type: "sign-in" } });
    const otp = mailbox.sent.at(-1)?.subject.split(" ")[0] ?? "";
    const response = await auth.api.signInEmailOTP({
      body: { email, otp },
      asResponse: true,
    });
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const headers = new Headers({
      cookie,
      [CLIENT_IP_HEADER]: "198.51.100.4",
      "user-agent": "audit-browser",
    });
    const { user } = z
      .object({ user: z.object({ id: z.string(), email: z.string() }) })
      .parse(await response.json());
    await auth.api.updateUser({ headers, body: { name } });
    return { headers, id: user.id, email: user.email };
  }

  test("invitations, joining, role changes and removal", async () => {
    const ada = await signUp("Ada");
    const bob = await signUp("Bob");
    const workspace = await auth.api.createOrganization({
      headers: ada.headers,
      body: { name: "Engines", slug: `engines-${crypto.randomUUID()}` },
    });
    const invitation = await auth.api.createInvitation({
      headers: ada.headers,
      body: { email: bob.email, role: "member", organizationId: workspace.id },
    });
    await auth.api.acceptInvitation({
      headers: bob.headers,
      body: { invitationId: invitation.id },
    });
    const members = await auth.api.listMembers({
      headers: ada.headers,
      query: { organizationId: workspace.id },
    });
    const bobMember = members.members.find((entry) => entry.userId === bob.id);
    await auth.api.updateMemberRole({
      headers: ada.headers,
      body: {
        memberId: bobMember?.id ?? "",
        role: "admin",
        organizationId: workspace.id,
      },
    });
    await auth.api.removeMember({
      headers: ada.headers,
      body: { memberIdOrEmail: bob.email, organizationId: workspace.id },
    });

    // Each one is passed on too, so the server can update open tabs. An
    // invitation is announced without its id, which opens the invite link.
    const by = { workspaceId: workspace.id, actorId: ada.id };
    expect(changes).toEqual([
      { ...by, action: "updated", id: workspace.id },
      { ...by, action: "created", id: bob.id, actorId: bob.id },
      { ...by, action: "updated", id: bob.id },
      { ...by, action: "deleted", id: bob.id },
    ]);

    const owner = await createUser("Reader");
    await addMember(workspace.id, owner.id, "owner");
    const log = await call(
      appRouter.auditLog.list,
      { workspaceId: workspace.id },
      { context: contextFor(owner) }
    );
    expect(actions(log.entries)).toEqual([
      "member.removed",
      "member.role_changed",
      "member.joined",
      "member.invited",
      "workspace.created",
    ]);
    const [, changed] = log.entries;
    expect(changed).toMatchObject({
      actorName: "Ada",
      data: { from: "member", to: "admin" },
      ip: "198.51.100.4",
      userAgent: "audit-browser",
    });
    expect(changed?.targetName).toContain("Bob");
    expect(log.entries[3]).toMatchObject({
      targetName: bob.email,
      data: { role: "member" },
    });
  });
});
