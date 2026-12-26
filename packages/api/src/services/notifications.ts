import { createHash } from "node:crypto";
import type { Database } from "@track0/db";
import { member, organization, user } from "@track0/db/schema/auth";
import {
  agent,
  issue,
  issueEvent,
  issueSubscriber,
  notification,
  notificationSetting,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import type { DigestItem, Mailer } from "@track0/email";
import { digestEmail } from "@track0/email";
import type { SQL } from "drizzle-orm";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { teamFilter, userCanSeeTeamSql } from "../access";

import { notFound } from "./errors";
import type { Executor } from "./workspaces";

type EventRow = typeof issueEvent.$inferSelect;
type NotificationInsert = typeof notification.$inferInsert;
export type EmailDigest =
  (typeof notificationSetting.$inferSelect)["emailDigest"];

/** Subscribes people to an issue, unless they unsubscribed from it before. */
export async function autoSubscribe(
  tx: Executor,
  issueId: string,
  userIds: (string | null | undefined)[]
) {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) {
    return;
  }
  await tx
    .insert(issueSubscriber)
    .values(ids.map((userId) => ({ issueId, userId })))
    .onConflictDoNothing();
}

async function assertIssue(db: Executor, workspaceId: string, issueId: string) {
  const [row] = await db
    .select({ id: issue.id })
    .from(issue)
    .where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Issue");
  }
}

export async function isSubscribed(
  db: Executor,
  workspaceId: string,
  issueId: string,
  userId: string
) {
  await assertIssue(db, workspaceId, issueId);
  const [row] = await db
    .select({ subscribed: issueSubscriber.subscribed })
    .from(issueSubscriber)
    .where(
      and(
        eq(issueSubscriber.issueId, issueId),
        eq(issueSubscriber.userId, userId)
      )
    )
    .limit(1);
  return { subscribed: row?.subscribed ?? false };
}

export async function setSubscribed(
  db: Database,
  input: {
    issueId: string;
    subscribed: boolean;
    userId: string;
    workspaceId: string;
  }
) {
  await assertIssue(db, input.workspaceId, input.issueId);
  await db
    .insert(issueSubscriber)
    .values({
      issueId: input.issueId,
      userId: input.userId,
      subscribed: input.subscribed,
    })
    .onConflictDoUpdate({
      target: [issueSubscriber.issueId, issueSubscriber.userId],
      set: { subscribed: input.subscribed },
    });
  return { subscribed: input.subscribed };
}

/** Subscribers of an issue who are still members of its workspace. */
async function subscribersOf(tx: Executor, event: EventRow) {
  const rows = await tx
    .select({ userId: issueSubscriber.userId })
    .from(issueSubscriber)
    .innerJoin(
      member,
      and(
        eq(member.userId, issueSubscriber.userId),
        eq(member.organizationId, event.workspaceId)
      )
    )
    .where(
      and(
        eq(issueSubscriber.issueId, event.issueId),
        eq(issueSubscriber.subscribed, true)
      )
    );
  return rows.map((row) => row.userId);
}

async function isWorkspaceMember(
  tx: Executor,
  workspaceId: string,
  userId: string
) {
  const [row] = await tx
    .select({ id: member.id })
    .from(member)
    .where(
      and(eq(member.organizationId, workspaceId), eq(member.userId, userId))
    )
    .limit(1);
  return Boolean(row);
}

function asId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The notifications one event creates, after updating who is subscribed.
 * Changes track0 makes itself (no actor) notify nobody.
 */
async function notificationsFor(
  tx: Executor,
  event: EventRow
): Promise<NotificationInsert[]> {
  const { actorId, type: eventType } = event;
  if (eventType === "sla_at_risk" || eventType === "sla_breached") {
    // track0's own warnings: everyone following the issue hears.
    return (await subscribersOf(tx, event)).map((userId) => ({
      workspaceId: event.workspaceId,
      issueId: event.issueId,
      eventId: event.id,
      actorId: null,
      userId,
      type: eventType,
      data: { dueAt: event.data.dueAt },
    }));
  }
  // track0's own changes notify nobody, except an automation's: those
  // read like a person's, with the automation named instead.
  const { automationName } = event.data;
  if (!actorId && typeof automationName !== "string") {
    return [];
  }
  const base = {
    workspaceId: event.workspaceId,
    issueId: event.issueId,
    eventId: event.id,
    actorId,
  };
  const extra = typeof automationName === "string" ? { automationName } : {};
  const toPerson = async (userId: string | null, type: string) => {
    if (
      !userId ||
      userId === actorId ||
      !(await isWorkspaceMember(tx, event.workspaceId, userId))
    ) {
      return [];
    }
    return [{ ...base, userId, type, data: { ...extra } }];
  };
  const toSubscribers = async (type: string, data = {}) =>
    (await subscribersOf(tx, event))
      .filter((userId) => userId !== actorId)
      .map((userId) => ({
        ...base,
        userId,
        type,
        data: { ...data, ...extra },
      }));

  switch (event.type) {
    case "created": {
      const assigneeId = asId(event.data.assigneeId);
      await autoSubscribe(tx, event.issueId, [actorId, assigneeId]);
      return toPerson(assigneeId, "assigned");
    }
    case "assignee_changed": {
      const assigneeId = asId(event.data.to);
      await autoSubscribe(tx, event.issueId, [assigneeId]);
      return toPerson(assigneeId, "assigned");
    }
    case "commented":
      await autoSubscribe(tx, event.issueId, [actorId]);
      return toSubscribers("comment", { commentId: event.data.commentId });
    case "state_changed":
      return toSubscribers("state_changed", { stateId: event.data.to });
    case "priority_changed":
      // Only raising an issue to urgent is worth an inbox item.
      return event.data.to === 1 ? toSubscribers("urgent") : [];
    default:
      return [];
  }
}

export interface ProcessedNotifications {
  notificationIds: string[];
  /** Whose inboxes got them. */
  userIds: string[];
  workspaceId: string;
}

/**
 * Turns new issue events into inbox notifications. Each batch locks its
 * events (skipping ones another server holds), so this is safe to run
 * from several servers at once.
 */
export function processIssueEvents(
  db: Database,
  limit = 200
): Promise<ProcessedNotifications[]> {
  return db.transaction(async (tx) => {
    const events = await tx
      .select()
      .from(issueEvent)
      .where(isNull(issueEvent.processedAt))
      .orderBy(asc(issueEvent.createdAt), asc(issueEvent.id))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (events.length === 0) {
      return [];
    }
    const byWorkspace = new Map<
      string,
      { ids: string[]; userIds: Set<string> }
    >();
    const handle = async (event: (typeof events)[number]) => {
      // A savepoint per event: one event that fails (say, its assignee was
      // deleted a moment ago) is skipped and marked processed, so it can't
      // stop every later notification.
      try {
        const created = await tx.transaction(async (savepoint) => {
          const rows = await notificationsFor(savepoint, event);
          if (rows.length === 0) {
            return [];
          }
          return await savepoint
            .insert(notification)
            .values(rows)
            .onConflictDoNothing()
            .returning({ id: notification.id, userId: notification.userId });
        });
        if (created.length === 0) {
          return;
        }
        const batch = byWorkspace.get(event.workspaceId) ?? {
          ids: [],
          userIds: new Set<string>(),
        };
        for (const row of created) {
          batch.ids.push(row.id);
          batch.userIds.add(row.userId);
        }
        byWorkspace.set(event.workspaceId, batch);
      } catch (error) {
        console.error(`[notifications] skipped issue event ${event.id}`, error);
      }
    };
    // One at a time, in order: an event's subscriptions decide who hears
    // about the next one, and a transaction runs one query at a time.
    await events.reduce<Promise<void>>(
      (previous, event) => previous.then(() => handle(event)),
      Promise.resolve()
    );
    await tx
      .update(issueEvent)
      .set({ processedAt: new Date() })
      .where(
        inArray(
          issueEvent.id,
          events.map((event) => event.id)
        )
      );
    return [...byWorkspace].map(([workspaceId, batch]) => ({
      workspaceId,
      notificationIds: batch.ids,
      userIds: [...batch.userIds],
    }));
  });
}

const actor = alias(user, "actor");

/** Inbox rows with what the UI and email need to say what happened. */
const inboxFields = {
  id: notification.id,
  workspaceId: notification.workspaceId,
  type: notification.type,
  data: notification.data,
  readAt: notification.readAt,
  createdAt: notification.createdAt,
  issueId: issue.id,
  identifier: sql<string>`${team.key} || '-' || ${issue.number}`,
  issueTitle: issue.title,
  actor: { id: actor.id, name: actor.name, image: actor.image },
  stateName: workflowState.name,
};

function selectInbox(db: Executor) {
  return db
    .select(inboxFields)
    .from(notification)
    .innerJoin(issue, eq(issue.id, notification.issueId))
    .innerJoin(team, eq(team.id, issue.teamId))
    .leftJoin(actor, eq(actor.id, notification.actorId))
    .leftJoin(
      workflowState,
      sql`${workflowState.id}::text = ${notification.data}->>'stateId'`
    );
}

type InboxRow = Awaited<ReturnType<typeof selectInbox>>[number];

/** "Sam assigned you", "Sam moved it to Done", … */
export function describeNotification(
  row: Pick<InboxRow, "type" | "stateName"> & {
    data?: Record<string, unknown>;
    actor: { name: string | null } | null;
  }
): string {
  const automationName = row.data?.automationName;
  const who =
    row.actor?.name ??
    (typeof automationName === "string"
      ? `Automation “${automationName}”`
      : "Someone");
  switch (row.type) {
    case "assigned":
      return `${who} assigned you`;
    case "comment":
      return `${who} commented`;
    case "state_changed":
      return row.stateName
        ? `${who} moved it to ${row.stateName}`
        : `${who} changed the status`;
    case "urgent":
      return `${who} marked it urgent`;
    case "sla_at_risk":
      return "Its SLA deadline is close";
    case "sla_breached":
      return "It missed its SLA deadline";
    default:
      return `${who} updated it`;
  }
}

const INBOX_LIMIT = 100;

export async function listNotifications(
  db: Executor,
  input: {
    teamIds?: string[];
    userId: string;
    workspaceId: string;
    unreadOnly?: boolean;
  }
) {
  const filters: SQL[] = [
    eq(notification.userId, input.userId),
    eq(notification.workspaceId, input.workspaceId),
  ];
  // Issues in teams they can no longer see drop out of the inbox.
  const visible = teamFilter(issue.teamId, input.teamIds);
  if (visible) {
    filters.push(visible);
  }
  if (input.unreadOnly) {
    filters.push(isNull(notification.readAt));
  }
  const rows = await selectInbox(db)
    .where(and(...filters))
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(INBOX_LIMIT);
  return rows.map((row) => ({ ...row, summary: describeNotification(row) }));
}

export async function unreadCount(
  db: Executor,
  input: { teamIds?: string[]; userId: string; workspaceId: string }
) {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(notification)
    .innerJoin(issue, eq(issue.id, notification.issueId))
    .where(
      and(
        eq(notification.userId, input.userId),
        eq(notification.workspaceId, input.workspaceId),
        isNull(notification.readAt),
        teamFilter(issue.teamId, input.teamIds)
      )
    );
  return { count: row?.count ?? 0 };
}

export interface MarkNotificationsInput {
  /** Leave out to mark the whole inbox. */
  notificationIds?: string[];
  read: boolean;
  userId: string;
  workspaceId: string;
}

/** Marks some or all of one person's notifications read or unread. */
export async function markNotifications(
  db: Database,
  input: MarkNotificationsInput
) {
  const filters: SQL[] = [
    eq(notification.userId, input.userId),
    eq(notification.workspaceId, input.workspaceId),
  ];
  if (input.notificationIds) {
    filters.push(inArray(notification.id, input.notificationIds));
  }
  const updated = await db
    .update(notification)
    .set({ readAt: input.read ? new Date() : null })
    .where(and(...filters))
    .returning({ id: notification.id });
  return { count: updated.length };
}

/** Deletes one person's read notifications in a workspace. */
export async function clearReadNotifications(
  db: Database,
  input: { userId: string; workspaceId: string }
) {
  const deleted = await db
    .delete(notification)
    .where(
      and(
        eq(notification.userId, input.userId),
        eq(notification.workspaceId, input.workspaceId),
        isNotNull(notification.readAt)
      )
    )
    .returning({ id: notification.id });
  return { count: deleted.length };
}

export async function getNotificationSettings(db: Executor, userId: string) {
  const [row] = await db
    .select({ emailDigest: notificationSetting.emailDigest })
    .from(notificationSetting)
    .where(eq(notificationSetting.userId, userId))
    .limit(1);
  return { emailDigest: row?.emailDigest ?? ("daily" as EmailDigest) };
}

export async function updateNotificationSettings(
  db: Database,
  input: { emailDigest: EmailDigest; userId: string }
) {
  await db
    .insert(notificationSetting)
    .values({ userId: input.userId, emailDigest: input.emailDigest })
    .onConflictDoUpdate({
      target: notificationSetting.userId,
      set: { emailDigest: input.emailDigest },
    });
  return { emailDigest: input.emailDigest };
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DIGEST_INTERVAL_MS: Record<Exclude<EmailDigest, "off">, number> = {
  hourly: HOUR_MS,
  daily: 24 * HOUR_MS,
};
/** Notifications this new are left for the app to show first. */
const DIGEST_GRACE_MS = 10 * MINUTE_MS;
const DIGEST_MAX_ITEMS = 50;

export interface DigestOptions {
  /** The web app's URL, for links in the email. */
  appUrl: string;
  mailer: Mailer;
  now?: Date;
}

/** People with unread notifications that no email has mentioned yet. */
function usersWaitingForDigest(db: Executor, before: Date) {
  return db
    .selectDistinct({ userId: notification.userId })
    .from(notification)
    .leftJoin(
      notificationSetting,
      eq(notificationSetting.userId, notification.userId)
    )
    .where(
      and(
        isNull(notification.readAt),
        isNull(notification.emailedAt),
        lt(notification.createdAt, before),
        sql`coalesce(${notificationSetting.emailDigest}, 'daily') <> 'off'`,
        // Agents can't receive email, even if one turns its digest on.
        sql`not exists (select 1 from ${agent} where ${agent.userId} = ${notification.userId})`
      )
    );
}

/** Sends one person's digest if it's due. Returns true if an email went out. */
async function sendDigestTo(
  db: Database,
  userId: string,
  options: Required<DigestOptions>
): Promise<boolean> {
  return await db.transaction(async (tx) => {
    await tx
      .insert(notificationSetting)
      .values({ userId })
      .onConflictDoNothing();
    // The row lock keeps two servers from sending the same digest.
    const [setting] = await tx
      .select()
      .from(notificationSetting)
      .where(eq(notificationSetting.userId, userId))
      .for("update", { skipLocked: true });
    if (!setting || setting.emailDigest === "off") {
      return false;
    }
    const interval = DIGEST_INTERVAL_MS[setting.emailDigest];
    const { now } = options;
    if (
      setting.lastDigestAt &&
      now.getTime() - setting.lastDigestAt.getTime() < interval
    ) {
      return false;
    }
    const [recipient] = await tx
      .select({ email: user.email })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1);
    if (!recipient) {
      return false;
    }
    const rows = await selectInbox(tx)
      .innerJoin(organization, eq(organization.id, notification.workspaceId))
      .where(
        and(
          eq(notification.userId, userId),
          isNull(notification.readAt),
          isNull(notification.emailedAt),
          lt(notification.createdAt, new Date(now.getTime() - DIGEST_GRACE_MS)),
          // Only issues in teams they can still see, in workspaces they
          // still belong to.
          userCanSeeTeamSql(userId)
        )
      )
      .orderBy(desc(notification.createdAt))
      .limit(DIGEST_MAX_ITEMS);
    if (rows.length === 0) {
      return false;
    }
    const slugs = await tx
      .select({
        id: organization.id,
        slug: organization.slug,
        name: organization.name,
      })
      .from(organization)
      .where(
        inArray(organization.id, [
          ...new Set(rows.map((row) => row.workspaceId)),
        ])
      );
    const workspaceOf = new Map(slugs.map((row) => [row.id, row]));
    const items: DigestItem[] = rows.map((row) => {
      const workspace = workspaceOf.get(row.workspaceId);
      return {
        summary: describeNotification(row),
        identifier: row.identifier,
        title: row.issueTitle,
        workspaceName: workspace?.name ?? "",
        url: new URL(
          `/${workspace?.slug ?? ""}/issue/${row.identifier}`,
          options.appUrl
        ).toString(),
      };
    });
    const firstSlug = workspaceOf.get(rows[0]?.workspaceId ?? "")?.slug ?? "";
    await options.mailer.send(
      digestEmail({
        to: recipient.email,
        items,
        inboxUrl: new URL(`/${firstSlug}/inbox`, options.appUrl).toString(),
        settingsNote: `You get this ${setting.emailDigest} when you have unread notifications. Change it from your track0 inbox.`,
        // A retry of the same digest (say, the send worked but saving
        // failed) has the same key, so the provider can drop the copy.
        idempotencyKey: `digest-${userId}-${createHash("sha256")
          .update(
            rows
              .map((row) => row.id)
              .sort()
              .join(",")
          )
          .digest("hex")
          .slice(0, 32)}`,
      })
    );
    await tx
      .update(notification)
      .set({ emailedAt: now })
      .where(
        inArray(
          notification.id,
          rows.map((row) => row.id)
        )
      );
    await tx
      .update(notificationSetting)
      .set({ lastDigestAt: now })
      .where(eq(notificationSetting.userId, userId));
    return true;
  });
}

/**
 * Emails each person a digest of unread notifications they haven't seen,
 * at most once per their digest interval. Does nothing without an email
 * provider.
 */
export async function sendNotificationDigests(
  db: Database,
  options: DigestOptions
): Promise<number> {
  if (!options.mailer.enabled) {
    return 0;
  }
  const now = options.now ?? new Date();
  const waiting = await usersWaitingForDigest(
    db,
    new Date(now.getTime() - DIGEST_GRACE_MS)
  );
  // One person at a time: each digest holds a connection and a row lock
  // while it waits on SMTP, so sending them all at once would starve the
  // pool that API requests use.
  const sendOne = async (userId: string) => {
    try {
      return await sendDigestTo(db, userId, { ...options, now });
    } catch (error) {
      console.error(`[digest] failed for ${userId}`, error);
      return false;
    }
  };
  return await waiting.reduce<Promise<number>>(
    async (count, row) => (await count) + ((await sendOne(row.userId)) ? 1 : 0),
    Promise.resolve(0)
  );
}
