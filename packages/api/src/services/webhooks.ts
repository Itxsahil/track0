import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { organization, user } from "@track0/db/schema/auth";
import {
  comment,
  issueEvent,
  webhook,
  webhookDelivery,
} from "@track0/db/schema/tracker";
import { and, asc, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";

import { badRequest, notFound } from "./errors";
import { getIssueById } from "./issues";
import type { Executor, WorkspaceRole } from "./workspaces";

export const WEBHOOK_EVENTS = [
  "issue.created",
  "issue.updated",
  "comment.created",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

/** Tries per delivery: the first send plus the retries below. */
export const MAX_ATTEMPTS = 6;
/** Wait before each retry: 1 min, 5 min, 30 min, 2 h, 6 h. */
const RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000, 21_600_000];
/** How long a server holds a delivery it's sending before another may. */
const LEASE_MS = 120_000;
const SEND_TIMEOUT_MS = 10_000;
const BATCH_SIZE = 20;
const EVENT_BATCH_SIZE = 200;

export function assertCanManageWebhooks(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can manage webhooks",
    });
  }
}

// --- URLs -----------------------------------------------------------------

/** http(s) only, with a host and no user:password. */
export function parseWebhookUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch (error) {
    throw new ORPCError("BAD_REQUEST", {
      message: "Enter a full URL, such as https://example.com/hooks",
      cause: error,
    });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw badRequest("Webhook URLs must start with https:// or http://");
  }
  if (url.username || url.password) {
    throw badRequest("Put credentials in the receiver, not in the URL");
  }
  return url;
}

function ipv4Number(address: string): number {
  return address
    .split(".")
    .reduce((total, part) => total * 256 + Number(part), 0);
}

const PRIVATE_V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function isPrivateV4(address: string) {
  const value = ipv4Number(address);
  return PRIVATE_V4.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    const start = ipv4Number(base);
    return value >= start && value < start + size;
  });
}

const MAPPED_V4 = /^::ffff:(?<v4>\d+\.\d+\.\d+\.\d+)$/iu;

/**
 * Loopback, private, link-local (cloud metadata lives there), carrier-grade
 * NAT, multicast and reserved addresses: places a webhook shouldn't reach.
 */
export function isPrivateAddress(address: string): boolean {
  const lower = address.toLowerCase();
  const mapped = MAPPED_V4.exec(lower)?.groups?.v4;
  if (mapped) {
    return isPrivateV4(mapped);
  }
  if (isIP(lower) === 4) {
    return isPrivateV4(lower);
  }
  return (
    lower === "::" ||
    lower === "::1" ||
    lower.startsWith("fc") ||
    lower.startsWith("fd") ||
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb") ||
    lower.startsWith("ff")
  );
}

/**
 * Refuses a host that is, or resolves to, a private address, unless the
 * server allows them (WEBHOOK_ALLOW_PRIVATE_URLS), so a webhook can't be
 * used to reach the server's own network.
 */
export async function assertPublicHost(url: URL, allowPrivate: boolean) {
  if (allowPrivate) {
    return;
  }
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true })).map((entry) => entry.address);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw badRequest(
      "That URL points at a private or local address, which this server doesn't allow"
    );
  }
}

// --- Signing ---------------------------------------------------------------

function newSecret() {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

/**
 * The X-Track0-Signature value: an HMAC-SHA256 of "<timestamp>.<body>"
 * with the webhook's secret. Receivers recompute it to check a delivery.
 */
export function signWebhook(secret: string, timestamp: string, body: string) {
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return `sha256=${digest}`;
}

// --- Managing webhooks -----------------------------------------------------

const listedFields = {
  id: webhook.id,
  url: webhook.url,
  description: webhook.description,
  events: webhook.events,
  enabled: webhook.enabled,
  createdAt: webhook.createdAt,
  lastStatus: sql<string | null>`(
    select ${webhookDelivery.status}::text from ${webhookDelivery}
    where ${webhookDelivery.webhookId} = ${webhook.id}
    order by ${webhookDelivery.createdAt} desc limit 1
  )`,
};

export function listWebhooks(db: Executor, workspaceId: string) {
  return db
    .select(listedFields)
    .from(webhook)
    .where(eq(webhook.workspaceId, workspaceId))
    .orderBy(asc(webhook.createdAt));
}

async function findWebhook(db: Executor, workspaceId: string, id: string) {
  const [row] = await db
    .select()
    .from(webhook)
    .where(and(eq(webhook.id, id), eq(webhook.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Webhook");
  }
  return row;
}

export interface CreateWebhookInput {
  actorId: string;
  allowPrivateUrls: boolean;
  description?: string;
  events?: WebhookEvent[];
  url: string;
  workspaceId: string;
}

/** Creates a webhook and returns its signing secret. */
export async function createWebhook(db: Database, input: CreateWebhookInput) {
  const url = parseWebhookUrl(input.url);
  await assertPublicHost(url, input.allowPrivateUrls);
  const [created] = await db
    .insert(webhook)
    .values({
      workspaceId: input.workspaceId,
      url: url.toString(),
      description: input.description ?? null,
      events: input.events ?? [],
      secret: newSecret(),
      createdById: input.actorId,
    })
    .returning();
  if (!created) {
    throw new Error("Webhook insert returned no row");
  }
  return created;
}

export async function updateWebhook(
  db: Database,
  input: {
    allowPrivateUrls: boolean;
    description?: string | null;
    enabled?: boolean;
    events?: WebhookEvent[];
    id: string;
    url?: string;
    workspaceId: string;
  }
) {
  await findWebhook(db, input.workspaceId, input.id);
  let url: string | undefined;
  if (input.url !== undefined) {
    const parsed = parseWebhookUrl(input.url);
    await assertPublicHost(parsed, input.allowPrivateUrls);
    url = parsed.toString();
  }
  const [updated] = await db
    .update(webhook)
    .set({
      url,
      description: input.description,
      enabled: input.enabled,
      events: input.events,
    })
    .where(eq(webhook.id, input.id))
    .returning({ id: webhook.id, url: webhook.url });
  return updated;
}

export async function deleteWebhook(
  db: Database,
  input: { id: string; workspaceId: string }
) {
  const current = await findWebhook(db, input.workspaceId, input.id);
  await db.delete(webhook).where(eq(webhook.id, input.id));
  return { id: input.id, url: current.url };
}

/** Replaces the signing secret, for when the old one leaked. */
export async function rotateWebhookSecret(
  db: Database,
  input: { id: string; workspaceId: string }
) {
  await findWebhook(db, input.workspaceId, input.id);
  const secret = newSecret();
  await db.update(webhook).set({ secret }).where(eq(webhook.id, input.id));
  return { id: input.id, secret };
}

/** The signing secret, for owners and admins setting up a receiver. */
export async function revealWebhookSecret(
  db: Database,
  input: { id: string; workspaceId: string }
) {
  const row = await findWebhook(db, input.workspaceId, input.id);
  return { id: row.id, secret: row.secret };
}

export async function listDeliveries(
  db: Database,
  input: { webhookId: string; workspaceId: string }
) {
  await findWebhook(db, input.workspaceId, input.webhookId);
  return db
    .select({
      id: webhookDelivery.id,
      event: webhookDelivery.event,
      status: webhookDelivery.status,
      attempts: webhookDelivery.attempts,
      responseStatus: webhookDelivery.responseStatus,
      error: webhookDelivery.error,
      nextAttemptAt: webhookDelivery.nextAttemptAt,
      deliveredAt: webhookDelivery.deliveredAt,
      createdAt: webhookDelivery.createdAt,
      payload: webhookDelivery.payload,
    })
    .from(webhookDelivery)
    .where(eq(webhookDelivery.webhookId, input.webhookId))
    .orderBy(desc(webhookDelivery.createdAt))
    .limit(50);
}

/** Sends a delivery again from the start, whatever happened to it. */
export async function redeliver(
  db: Database,
  input: { deliveryId: string; workspaceId: string }
) {
  const [row] = await db
    .update(webhookDelivery)
    .set({
      status: "pending",
      attempts: 0,
      nextAttemptAt: new Date(),
      error: null,
      responseStatus: null,
    })
    .where(
      and(
        eq(webhookDelivery.id, input.deliveryId),
        eq(webhookDelivery.workspaceId, input.workspaceId)
      )
    )
    .returning({ id: webhookDelivery.id });
  if (!row) {
    throw notFound("Delivery");
  }
  return row;
}

/** Queues a "ping" delivery, to check a receiver works. */
export async function sendTestDelivery(
  db: Database,
  input: { id: string; workspaceId: string }
) {
  const row = await findWebhook(db, input.workspaceId, input.id);
  const [queued] = await db
    .insert(webhookDelivery)
    .values({
      webhookId: row.id,
      workspaceId: row.workspaceId,
      event: "ping",
      payload: {
        event: "ping",
        createdAt: new Date().toISOString(),
        webhook: { id: row.id, url: row.url },
      },
    })
    .returning({ id: webhookDelivery.id });
  return queued;
}

// --- Queueing deliveries from issue events --------------------------------

function webhookEventFor(type: string): WebhookEvent {
  if (type === "created") {
    return "issue.created";
  }
  if (type === "commented") {
    return "comment.created";
  }
  return "issue.updated";
}

type EventRow = typeof issueEvent.$inferSelect;

async function payloadFor(
  db: Executor,
  event: EventRow,
  appUrl: string,
  slug: string
) {
  const found = await getIssueById(db, event.workspaceId, event.issueId);
  if (!found) {
    return null;
  }
  const [actor] = event.actorId
    ? await db
        .select({ id: user.id, name: user.name })
        .from(user)
        .where(eq(user.id, event.actorId))
        .limit(1)
    : [];
  const commentId =
    event.type === "commented" && typeof event.data.commentId === "string"
      ? event.data.commentId
      : null;
  const [commented] = commentId
    ? await db
        .select({ id: comment.id, body: comment.body })
        .from(comment)
        .where(eq(comment.id, commentId))
        .limit(1)
    : [];
  const name = webhookEventFor(event.type);
  return {
    event: name,
    change: name === "issue.updated" ? event.type : null,
    createdAt: event.createdAt.toISOString(),
    workspace: { id: event.workspaceId, slug },
    actor: actor ?? null,
    issue: {
      id: found.id,
      identifier: found.identifier,
      title: found.title,
      url: new URL(`/${slug}/issue/${found.identifier}`, appUrl).toString(),
      state: found.stateName,
      stateCategory: found.stateCategory,
      priority: found.priority,
      assigneeId: found.assigneeId,
      teamId: found.teamId,
    },
    data: event.data,
    comment: commented ?? null,
  };
}

/**
 * Turns new issue events into deliveries for the webhooks that want them.
 * Locks its batch of events, so several servers can run it at once.
 * Returns how many deliveries it queued.
 */
export function queueWebhookDeliveries(
  db: Database,
  options: { appUrl: string }
): Promise<number> {
  return db.transaction(async (tx) => {
    const events = await tx
      .select()
      .from(issueEvent)
      .where(isNull(issueEvent.webhookQueuedAt))
      .orderBy(asc(issueEvent.createdAt), asc(issueEvent.id))
      .limit(EVENT_BATCH_SIZE)
      .for("update", { skipLocked: true });
    if (events.length === 0) {
      return 0;
    }
    const workspaceIds = [...new Set(events.map((event) => event.workspaceId))];
    const hooks = await tx
      .select({
        id: webhook.id,
        workspaceId: webhook.workspaceId,
        events: webhook.events,
        createdAt: webhook.createdAt,
        slug: organization.slug,
      })
      .from(webhook)
      .innerJoin(organization, eq(organization.id, webhook.workspaceId))
      .where(
        and(
          inArray(webhook.workspaceId, workspaceIds),
          eq(webhook.enabled, true)
        )
      );
    const wantedBy = events.map((event) => {
      const name = webhookEventFor(event.type);
      return hooks.filter(
        (hook) =>
          hook.workspaceId === event.workspaceId &&
          hook.createdAt <= event.createdAt &&
          (hook.events.length === 0 || hook.events.includes(name))
      );
    });
    // Each payload describes the issue as it is now. The reads go through
    // the pool, not this transaction (one connection runs one query at a
    // time), and Promise.all keeps them in event order, so deliveries
    // queue in the order things happened.
    const payloads = await Promise.all(
      events.map((event, index) => {
        const first = wantedBy[index]?.[0];
        return first
          ? payloadFor(db, event, options.appUrl, first.slug)
          : Promise.resolve(null);
      })
    );
    const rows = events.flatMap((event, index) => {
      const payload = payloads[index];
      if (!payload) {
        return [];
      }
      return (wantedBy[index] ?? []).map((hook) => ({
        webhookId: hook.id,
        workspaceId: event.workspaceId,
        event: payload.event,
        payload,
      }));
    });
    if (rows.length > 0) {
      await tx.insert(webhookDelivery).values(rows);
    }
    await tx
      .update(issueEvent)
      .set({ webhookQueuedAt: new Date() })
      .where(
        inArray(
          issueEvent.id,
          events.map((event) => event.id)
        )
      );
    return rows.length;
  });
}

// --- Sending deliveries ----------------------------------------------------

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface SendOptions {
  /** Lets webhooks reach private and local addresses (for development). */
  allowPrivateUrls: boolean;
  fetch?: Fetch;
  now?: Date;
}

/**
 * Claims due deliveries so no other server sends them meanwhile. Without
 * an explicit time it compares against the database's clock: timestamps
 * are stored to the microsecond, and a JavaScript Date (milliseconds)
 * taken right after queueing can read as slightly earlier.
 */
function claimDueDeliveries(db: Database, now: Date, explicitNow: boolean) {
  return db.transaction(async (tx) => {
    const due = await tx
      .select({ id: webhookDelivery.id })
      .from(webhookDelivery)
      .where(
        and(
          eq(webhookDelivery.status, "pending"),
          lte(webhookDelivery.nextAttemptAt, explicitNow ? now : sql`now()`)
        )
      )
      .orderBy(asc(webhookDelivery.nextAttemptAt))
      .limit(BATCH_SIZE)
      .for("update", { skipLocked: true });
    if (due.length === 0) {
      return [];
    }
    return tx
      .update(webhookDelivery)
      .set({ nextAttemptAt: new Date(now.getTime() + LEASE_MS) })
      .where(
        inArray(
          webhookDelivery.id,
          due.map((row) => row.id)
        )
      )
      .returning();
  });
}

type DeliveryRow = typeof webhookDelivery.$inferSelect;

interface Outcome {
  error: string | null;
  ok: boolean;
  status: number | null;
}

async function attempt(
  db: Database,
  delivery: DeliveryRow,
  options: SendOptions
): Promise<Outcome> {
  const [hook] = await db
    .select()
    .from(webhook)
    .where(eq(webhook.id, delivery.webhookId))
    .limit(1);
  if (!hook?.enabled) {
    return { ok: false, status: null, error: "The webhook is turned off" };
  }
  try {
    const url = parseWebhookUrl(hook.url);
    await assertPublicHost(url, options.allowPrivateUrls);
    const body = JSON.stringify(delivery.payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const response = await (options.fetch ?? fetch)(url.toString(), {
      method: "POST",
      // Redirects could lead somewhere the address check didn't cover.
      redirect: "manual",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "user-agent": "track0-webhooks",
        "x-track0-event": delivery.event,
        "x-track0-delivery": delivery.id,
        "x-track0-timestamp": timestamp,
        "x-track0-signature": signWebhook(hook.secret, timestamp, body),
      },
      body,
    });
    const ok = response.status >= 200 && response.status < 300;
    return {
      ok,
      status: response.status,
      error: ok ? null : `The receiver answered ${response.status}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, status: null, error: message.slice(0, 500) };
  }
}

/**
 * Sends the deliveries that are due. A 2xx answer counts as delivered;
 * anything else is retried with backoff until MAX_ATTEMPTS.
 */
export async function sendDueWebhookDeliveries(
  db: Database,
  options: SendOptions
): Promise<{ failed: number; retrying: number; succeeded: number }> {
  const now = options.now ?? new Date();
  const claimed = await claimDueDeliveries(db, now, options.now !== undefined);
  const totals = { succeeded: 0, retrying: 0, failed: 0 };
  await Promise.all(
    claimed.map(async (delivery) => {
      const outcome = await attempt(db, delivery, options);
      const attempts = delivery.attempts + 1;
      if (outcome.ok) {
        totals.succeeded += 1;
        await db
          .update(webhookDelivery)
          .set({
            status: "succeeded",
            attempts,
            responseStatus: outcome.status,
            error: null,
            deliveredAt: new Date(),
          })
          .where(eq(webhookDelivery.id, delivery.id));
        return;
      }
      const delay =
        attempts < MAX_ATTEMPTS ? RETRY_DELAYS_MS[attempts - 1] : undefined;
      if (delay === undefined) {
        totals.failed += 1;
      } else {
        totals.retrying += 1;
      }
      await db
        .update(webhookDelivery)
        .set({
          status: delay === undefined ? "failed" : "pending",
          attempts,
          responseStatus: outcome.status,
          error: outcome.error,
          nextAttemptAt:
            delay === undefined
              ? delivery.nextAttemptAt
              : new Date(now.getTime() + delay),
        })
        .where(eq(webhookDelivery.id, delivery.id));
    })
  );
  return totals;
}
