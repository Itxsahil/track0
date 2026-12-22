import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { call, ORPCError } from "@orpc/server";
import { isPrivateAddress } from "@track0/auth/network";
import { issueEvent, webhookDelivery } from "@track0/db/schema/tracker";
import { serve } from "bun";
import { eq } from "drizzle-orm";

import { appRouter } from "../src/routers/index";
import { createComment } from "../src/services/comments";
import { createIssue, updateIssue } from "../src/services/issues";
import { createTeam } from "../src/services/teams";
import {
  MAX_ATTEMPTS,
  queueWebhookDeliveries,
  sendDueWebhookDeliveries,
  signWebhook,
} from "../src/services/webhooks";
import {
  addMember,
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  truncateAll,
} from "./helpers";

const appUrl = "http://localhost:3001";

interface Received {
  body: string;
  headers: Headers;
}

/** A real HTTP receiver; answers with whatever status `reply` holds. */
const received: Received[] = [];
let reply = 200;
const receiver = serve({
  port: 0,
  async fetch(request) {
    received.push({ body: await request.text(), headers: request.headers });
    return new Response("ok", { status: reply });
  },
});
const receiverUrl = `http://127.0.0.1:${receiver.port}/hooks`;

beforeAll(migrateFresh);
beforeEach(async () => {
  await truncateAll();
  received.length = 0;
  reply = 200;
});
afterAll(() => receiver.stop(true));

async function errorCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  return error instanceof ORPCError ? error.code : null;
}

async function setup() {
  const owner = await createUser("Ada Lovelace");
  const workspace = await createWorkspace(owner.id);
  const team = await createTeam(db, {
    workspaceId: workspace.id,
    key: "ENG",
    name: "Engineering",
  });
  // Locally, receivers live on 127.0.0.1, so tests allow private URLs.
  const ownerContext = {
    context: { ...contextFor(owner), webhooksAllowPrivateUrls: true },
  };
  const addWebhook = (events?: ("issue.created" | "comment.created")[]) =>
    call(
      appRouter.webhooks.create,
      { workspaceId: workspace.id, url: receiverUrl, events },
      ownerContext
    );
  return { owner, workspace, team, ownerContext, addWebhook };
}

const deliver = () => sendDueWebhookDeliveries(db, { allowPrivateUrls: true });

describe("webhook URLs", () => {
  test("private and local addresses are recognised", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:10.0.0.1",
    ]) {
      expect(isPrivateAddress(address)).toBe(true);
    }
    for (const address of ["93.184.216.34", "1.1.1.1", "2606:4700::1111"]) {
      expect(isPrivateAddress(address)).toBe(false);
    }
  });

  test("bad URLs and private hosts are refused unless the server allows them", async () => {
    const owner = await createUser("Owner");
    const workspace = await createWorkspace(owner.id);
    const strict = { context: contextFor(owner) };
    const urls = [
      "ftp://example.com/hooks",
      "not a url",
      "https://user:pass@example.com/hooks",
      "http://127.0.0.1:9000/hooks",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/hooks",
    ];
    const codes = await Promise.all(
      urls.map((url) =>
        errorCode(
          call(
            appRouter.webhooks.create,
            { workspaceId: workspace.id, url },
            strict
          )
        )
      )
    );
    expect(codes).toEqual(urls.map(() => "BAD_REQUEST"));
  });

  test("only owners and admins manage webhooks", async () => {
    const { workspace } = await setup();
    const member = await createUser("Member");
    await addMember(workspace.id, member.id);
    const asMember = {
      context: { ...contextFor(member), webhooksAllowPrivateUrls: true },
    };
    expect(
      await errorCode(
        call(
          appRouter.webhooks.create,
          { workspaceId: workspace.id, url: receiverUrl },
          asMember
        )
      )
    ).toBe("FORBIDDEN");
    expect(
      await errorCode(
        call(appRouter.webhooks.list, { workspaceId: workspace.id }, asMember)
      )
    ).toBe("FORBIDDEN");
  });
});

describe("webhook deliveries", () => {
  test("an issue event arrives signed, with the issue and who did it", async () => {
    const { owner, workspace, team, addWebhook } = await setup();
    const hook = await addWebhook();
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Login redirect loop",
      priority: 1,
    });
    expect(await queueWebhookDeliveries(db, { appUrl })).toBe(1);
    expect(await deliver()).toEqual({ succeeded: 1, retrying: 0, failed: 0 });

    expect(received).toHaveLength(1);
    const [first] = received;
    const timestamp = first?.headers.get("x-track0-timestamp") ?? "";
    expect(first?.headers.get("x-track0-event")).toBe("issue.created");
    expect(first?.headers.get("x-track0-signature")).toBe(
      signWebhook(hook.secret, timestamp, first?.body ?? "")
    );
    const payload = JSON.parse(first?.body ?? "{}");
    expect(payload).toEqual(
      expect.objectContaining({
        event: "issue.created",
        actor: { id: owner.id, name: "Ada Lovelace" },
        issue: expect.objectContaining({
          identifier: "ENG-1",
          title: "Login redirect loop",
          state: "Backlog",
          priority: 1,
          url: `${appUrl}/${workspace.slug}/issue/ENG-1`,
        }),
      })
    );
    const [row] = await db.select().from(webhookDelivery);
    expect(row?.status).toBe("succeeded");
    expect(row?.responseStatus).toBe(200);
  });

  test("updates and comments become issue.updated and comment.created", async () => {
    const { owner, workspace, team, addWebhook } = await setup();
    await addWebhook();
    const created = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Health check",
    });
    await updateIssue(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      actorId: owner.id,
      priority: 2,
    });
    await createComment(db, {
      workspaceId: workspace.id,
      issueId: created.id,
      authorId: owner.id,
      body: "On it",
    });
    await queueWebhookDeliveries(db, { appUrl });
    await deliver();
    const payloads = received.map((entry) => JSON.parse(entry.body));
    expect(payloads.map((payload) => payload.event).sort()).toEqual([
      "comment.created",
      "issue.created",
      "issue.updated",
    ]);
    const updated = payloads.find(
      (payload) => payload.event === "issue.updated"
    );
    expect(updated?.change).toBe("priority_changed");
    const commented = payloads.find(
      (payload) => payload.event === "comment.created"
    );
    expect(commented?.comment?.body).toBe("On it");
  });

  test("only matching, enabled webhooks created before the event get it", async () => {
    const { owner, workspace, team, ownerContext, addWebhook } = await setup();
    const early = await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Before any webhook",
    });
    const commentsOnly = await addWebhook(["comment.created"]);
    const off = await addWebhook();
    await call(
      appRouter.webhooks.update,
      { workspaceId: workspace.id, id: off.id, enabled: false },
      ownerContext
    );
    // Another workspace's events never reach this one's webhooks.
    const stranger = await createUser("Stranger");
    const elsewhere = await createWorkspace(stranger.id);
    const elsewhereTeam = await createTeam(db, {
      workspaceId: elsewhere.id,
      key: "OPS",
      name: "Ops",
    });
    await createIssue(db, {
      workspaceId: elsewhere.id,
      teamId: elsewhereTeam.id,
      actorId: stranger.id,
      title: "Elsewhere",
    });
    await createComment(db, {
      workspaceId: workspace.id,
      issueId: early.id,
      authorId: owner.id,
      body: "Comment after the webhook",
    });

    await queueWebhookDeliveries(db, { appUrl });
    const rows = await db.select().from(webhookDelivery);
    expect(rows.map((row) => [row.webhookId, row.event])).toEqual([
      [commentsOnly.id, "comment.created"],
    ]);
    // Every event is marked, so nothing is queued twice.
    const pending = await db
      .select({ id: issueEvent.id, queued: issueEvent.webhookQueuedAt })
      .from(issueEvent);
    expect(pending.every((event) => event.queued !== null)).toBe(true);
    expect(await queueWebhookDeliveries(db, { appUrl })).toBe(0);
  });

  test("failures are retried with backoff, then marked failed", async () => {
    const { owner, workspace, team, addWebhook } = await setup();
    await addWebhook();
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Flaky receiver",
    });
    await queueWebhookDeliveries(db, { appUrl });
    reply = 500;

    let now = new Date();
    expect(
      await sendDueWebhookDeliveries(db, { allowPrivateUrls: true, now })
    ).toEqual({ succeeded: 0, retrying: 1, failed: 0 });
    let [row] = await db.select().from(webhookDelivery);
    expect(row?.status).toBe("pending");
    expect(row?.attempts).toBe(1);
    expect(row?.responseStatus).toBe(500);
    expect(row?.nextAttemptAt.getTime()).toBe(now.getTime() + 60_000);

    // Not due yet: nothing is sent.
    expect(
      await sendDueWebhookDeliveries(db, { allowPrivateUrls: true, now })
    ).toEqual({ succeeded: 0, retrying: 0, failed: 0 });

    /** Moves the clock past the next retry and lets it run. */
    const retryWhenDue = async () => {
      now = new Date((row?.nextAttemptAt.getTime() ?? 0) + 1);
      await sendDueWebhookDeliveries(db, { allowPrivateUrls: true, now });
      [row] = await db.select().from(webhookDelivery);
    };
    // Retries 2 to 6, each after the backoff the previous one set.
    expect(MAX_ATTEMPTS).toBe(6);
    await retryWhenDue();
    await retryWhenDue();
    await retryWhenDue();
    await retryWhenDue();
    expect(row?.status).toBe("pending");
    await retryWhenDue();
    expect(row?.status).toBe("failed");
    expect(row?.attempts).toBe(MAX_ATTEMPTS);
    expect(received).toHaveLength(MAX_ATTEMPTS);
  });

  test("redeliver and the test ping go out again", async () => {
    const { workspace, ownerContext, addWebhook } = await setup();
    const hook = await addWebhook();
    reply = 503;
    await call(
      appRouter.webhooks.test,
      { workspaceId: workspace.id, id: hook.id },
      ownerContext
    );
    await deliver();
    const [failedOnce] = await call(
      appRouter.webhooks.deliveries,
      { workspaceId: workspace.id, webhookId: hook.id },
      ownerContext
    );
    expect(failedOnce).toEqual(
      expect.objectContaining({ event: "ping", status: "pending" })
    );

    reply = 200;
    await call(
      appRouter.webhooks.redeliver,
      { workspaceId: workspace.id, deliveryId: failedOnce?.id ?? "" },
      ownerContext
    );
    await deliver();
    const [after] = await call(
      appRouter.webhooks.deliveries,
      { workspaceId: workspace.id, webhookId: hook.id },
      ownerContext
    );
    expect(after?.status).toBe("succeeded");
    expect(
      received.map((entry) => entry.headers.get("x-track0-event"))
    ).toEqual(["ping", "ping"]);
  });

  test("a private address is refused at send time unless allowed", async () => {
    const { owner, workspace, team, addWebhook } = await setup();
    await addWebhook();
    await createIssue(db, {
      workspaceId: workspace.id,
      teamId: team.id,
      actorId: owner.id,
      title: "Should not reach localhost",
    });
    await queueWebhookDeliveries(db, { appUrl });
    expect(
      await sendDueWebhookDeliveries(db, { allowPrivateUrls: false })
    ).toEqual({ succeeded: 0, retrying: 1, failed: 0 });
    expect(received).toEqual([]);
    const [row] = await db.select().from(webhookDelivery);
    expect(row?.error).toContain("private or local address");
  });

  test("rotating the secret changes the signature key", async () => {
    const { workspace, ownerContext, addWebhook } = await setup();
    const hook = await addWebhook();
    const rotated = await call(
      appRouter.webhooks.rotateSecret,
      { workspaceId: workspace.id, id: hook.id },
      ownerContext
    );
    expect(rotated.secret).not.toBe(hook.secret);
    const revealed = await call(
      appRouter.webhooks.revealSecret,
      { workspaceId: workspace.id, id: hook.id },
      ownerContext
    );
    expect(revealed.secret).toBe(rotated.secret);
    await call(
      appRouter.webhooks.test,
      { workspaceId: workspace.id, id: hook.id },
      ownerContext
    );
    await deliver();
    const [first] = received;
    expect(first?.headers.get("x-track0-signature")).toBe(
      signWebhook(
        rotated.secret,
        first?.headers.get("x-track0-timestamp") ?? "",
        first?.body ?? ""
      )
    );
    const deleted = await db
      .delete(webhookDelivery)
      .where(eq(webhookDelivery.webhookId, hook.id))
      .returning({ id: webhookDelivery.id });
    expect(deleted).toHaveLength(1);
  });
});
