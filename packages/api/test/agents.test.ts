import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { account, member } from "@track0/db/schema/auth";
import { createMemoryMailer } from "@track0/email";
import { and, eq } from "drizzle-orm";

import {
  createPublicApiHandler,
  PUBLIC_API_PREFIX,
  publicApiContext,
} from "../src/public-api";
import { appRouter } from "../src/routers/index";
import { authenticateApiKey } from "../src/services/api-keys";
import {
  createIssue,
  getIssueById,
  listIssueActivity,
} from "../src/services/issues";
import {
  processIssueEvents,
  sendNotificationDigests,
} from "../src/services/notifications";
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
const MINUTE = 60 * 1000;

async function asKey(secret: string, path: string, body: unknown) {
  const raw = new Request(`http://track0.test${PUBLIC_API_PREFIX}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${secret}`,
    },
    body: JSON.stringify(body),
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

async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  return error instanceof ORPCError ? error.code : null;
}

async function setup() {
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  const ownerContext = { context: contextFor(owner) };
  const agent = await call(
    appRouter.agents.create,
    {
      workspaceId: workspace.id,
      name: "Claude",
      description: "Picks up bugs",
    },
    ownerContext
  );
  return { owner, workspace, team, agent, ownerContext };
}

describe("agents", () => {
  test("an agent is a member that can't sign in and shows as an agent", async () => {
    const { workspace, agent, ownerContext } = await setup();
    const members = await call(
      appRouter.workspaces.members,
      { workspaceId: workspace.id },
      ownerContext
    );
    const listed = members.find((row) => row.id === agent.id);
    expect(listed?.isAgent).toBe(true);
    expect(members.find((row) => row.name === "Owner")?.isAgent).toBe(false);
    // No account row means no password and no social login.
    expect(
      await db.select().from(account).where(eq(account.userId, agent.id))
    ).toEqual([]);

    const agents = await call(
      appRouter.agents.list,
      { workspaceId: workspace.id },
      ownerContext
    );
    expect(agents).toEqual([
      expect.objectContaining({
        id: agent.id,
        name: "Claude",
        description: "Picks up bugs",
        activeKeys: 0,
      }),
    ]);
  });

  test("only owners and admins manage agents", async () => {
    const { workspace, agent } = await setup();
    const regular = await createUser("Member");
    await addMember(workspace.id, regular.id);
    const asMember = { context: contextFor(regular) };
    expect(
      await errorCode(
        call(
          appRouter.agents.create,
          { workspaceId: workspace.id, name: "Bot" },
          asMember
        )
      )
    ).toBe("FORBIDDEN");
    expect(
      await errorCode(
        call(
          appRouter.agents.createKey,
          { workspaceId: workspace.id, agentId: agent.id, name: "k" },
          asMember
        )
      )
    ).toBe("FORBIDDEN");
    // Members can still see who the agents are.
    const listed = await call(
      appRouter.agents.list,
      { workspaceId: workspace.id },
      asMember
    );
    expect(listed).toHaveLength(1);
  });

  test("an agent works through its key and hears about assigned issues", async () => {
    const { owner, workspace, team, agent, ownerContext } = await setup();
    const { secret } = await call(
      appRouter.agents.createKey,
      { workspaceId: workspace.id, agentId: agent.id, name: "Runner" },
      ownerContext
    );
    const issue = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Login redirect loop",
      assigneeId: agent.id,
    });
    await processIssueEvents(db);

    const inbox = await asKey(secret, "/notifications/list", {
      workspaceId: workspace.id,
    });
    expect(inbox.status).toBe(200);
    const notifications = (await inbox.json()) as {
      identifier: string;
      summary: string;
      type: string;
    }[];
    expect(notifications).toEqual([
      expect.objectContaining({
        type: "assigned",
        identifier: "ENG-1",
        summary: "Owner assigned you",
      }),
    ]);

    const comment = await asKey(secret, "/comments/create", {
      workspaceId: workspace.id,
      issueId: issue.id,
      body: "Found it: the next param is encoded twice.",
    });
    expect(comment.status).toBe(200);
    expect(((await comment.json()) as { authorId: string }).authorId).toBe(
      agent.id
    );

    // An agent's key can't make more keys or manage agents.
    const minted = await asKey(secret, "/agents/createKey", {
      workspaceId: workspace.id,
      agentId: agent.id,
      name: "Another",
    });
    expect(minted.status).toBe(403);
  });

  test("agents get no email digests", async () => {
    const { owner, workspace, team, agent } = await setup();
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "For the agent",
      assigneeId: agent.id,
    });
    await processIssueEvents(db);
    const mailer = createMemoryMailer();
    const sent = await sendNotificationDigests(db, {
      mailer,
      appUrl: "http://localhost:3001",
      now: new Date(Date.now() + 15 * MINUTE),
    });
    expect(sent).toBe(0);
    expect(mailer.sent).toEqual([]);
  });

  test("removing an agent revokes its keys and unassigns its issues", async () => {
    const { owner, workspace, team, agent, ownerContext } = await setup();
    const { secret } = await call(
      appRouter.agents.createKey,
      { workspaceId: workspace.id, agentId: agent.id, name: "Runner" },
      ownerContext
    );
    const issue = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Assigned to the agent",
      assigneeId: agent.id,
    });
    await call(
      appRouter.agents.remove,
      { workspaceId: workspace.id, agentId: agent.id },
      ownerContext
    );

    expect(await authenticateApiKey(db, secret)).toBeNull();
    expect(
      await db
        .select()
        .from(member)
        .where(
          and(
            eq(member.organizationId, workspace.id),
            eq(member.userId, agent.id)
          )
        )
    ).toEqual([]);
    expect((await getIssueById(db, workspace.id, issue.id))?.assigneeId).toBe(
      null
    );
    const activity = await listIssueActivity(db, workspace.id, issue.id);
    expect(activity.map((event) => event.type)).toContain("assignee_changed");
    expect(
      await call(
        appRouter.agents.list,
        { workspaceId: workspace.id },
        ownerContext
      )
    ).toEqual([]);
    expect(
      await errorCode(
        call(
          appRouter.agents.remove,
          { workspaceId: workspace.id, agentId: agent.id },
          ownerContext
        )
      )
    ).toBe("NOT_FOUND");
  });
});
