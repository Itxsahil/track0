import type { Database } from "@track0/db";
import type { Mailer } from "@track0/email";

import type { Publish } from "./realtime";
import { cleanUpAttachments } from "./services/attachments";
import type { AutomationTouch } from "./services/automations";
import {
  processAutomationEvents,
  processStaleAutomations,
} from "./services/automations";
import type { RolloverResult } from "./services/cycles";
import { planCyclesForAllTeams, rolloverDueCycles } from "./services/cycles";
import { failStaleImports } from "./services/importers/core";
import type { ProcessedNotifications } from "./services/notifications";
import {
  processIssueEvents,
  sendNotificationDigests,
} from "./services/notifications";
import { flagSlaDeadlines } from "./services/sla";
import {
  queueWebhookDeliveries,
  sendDueWebhookDeliveries,
} from "./services/webhooks";
import type { StorageSettings } from "./storage";

function publishRollover(publish: Publish, results: RolloverResult[]) {
  for (const result of results) {
    for (const id of result.cycleIds) {
      publish(result.workspaceId, {
        entity: "cycle",
        action: "updated",
        id,
        actorId: null,
      });
    }
    for (const id of result.issueIds) {
      publish(result.workspaceId, {
        entity: "issue",
        action: "updated",
        id,
        actorId: null,
      });
    }
  }
}

function publishNotifications(
  publish: Publish,
  results: ProcessedNotifications[]
) {
  // Tabs refetch their own inbox, so one event per workspace is enough;
  // only the people with new notifications get it.
  for (const result of results) {
    const [first] = result.notificationIds;
    if (first) {
      publish(result.workspaceId, {
        entity: "notification",
        action: "created",
        id: first,
        actorId: null,
        recipientIds: result.userIds,
      });
    }
  }
}

export interface JobOptions {
  /** The web app's URL, for links in emails and webhook payloads. */
  appUrl: string;
  mailer: Mailer;
  /** Where attachments live; without it, attachment cleanup is skipped. */
  storage?: StorageSettings;
  /** Lets webhooks reach private and local addresses (for development). */
  webhooksAllowPrivateUrls?: boolean;
}

/** Queues webhook deliveries for new events, then sends what's due. */
export async function runWebhookJob(db: Database, options: JobOptions) {
  await queueWebhookDeliveries(db, { appUrl: options.appUrl });
  await sendDueWebhookDeliveries(db, {
    allowPrivateUrls: options.webhooksAllowPrivateUrls === true,
  });
}

function publishTouched(publish: Publish, touched: AutomationTouch[]) {
  for (const row of touched) {
    publish(row.workspaceId, {
      entity: "issue",
      action: "updated",
      id: row.issueId,
      actorId: null,
    });
  }
}

/** Runs automations on new issue events. Runs every few seconds. */
export async function runAutomationJob(db: Database, publish: Publish) {
  publishTouched(publish, await processAutomationEvents(db));
}

/** Turns new issue events into notifications. Runs every few seconds. */
export async function runNotificationJob(db: Database, publish: Publish) {
  publishNotifications(publish, await processIssueEvents(db));
}

/**
 * One pass of the slower, time-based work: closing ended cycles, planning
 * new ones and sending email digests.
 */
export async function runScheduledJobs(
  db: Database,
  publish: Publish,
  options: JobOptions,
  now = new Date()
) {
  publishRollover(publish, await rolloverDueCycles(db, now));
  publishRollover(publish, await planCyclesForAllTeams(db, now));
  publishTouched(publish, await processStaleAutomations(db, now));
  const flagged = await flagSlaDeadlines(db, now);
  for (const row of [...flagged.breached, ...flagged.atRisk]) {
    publish(row.workspaceId, {
      entity: "issue",
      action: "updated",
      id: row.id,
      actorId: null,
    });
  }
  await sendNotificationDigests(db, { ...options, now });
  await failStaleImports(db, now);
}

const SCHEDULED_INTERVAL_MS = 60_000;
const ATTACHMENT_CLEANUP_INTERVAL_MS = 60 * 60_000;
const NOTIFICATION_INTERVAL_MS = 3000;
const WEBHOOK_INTERVAL_MS = 2000;

/** Calls `run` every `intervalMs`, skipping a tick while the last one runs. */
function every(name: string, intervalMs: number, run: () => Promise<void>) {
  let running = false;
  const tick = async () => {
    if (running) {
      return;
    }
    running = true;
    try {
      await run();
    } catch (error) {
      console.error(`[jobs] ${name} failed`, error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  tick();
  return () => clearInterval(timer);
}

/**
 * Runs the background jobs inside this process. Every job locks the rows
 * it changes, so several servers can run them at once. Returns a function
 * that stops them.
 */
export function startScheduledJobs(
  db: Database,
  publish: Publish,
  options: JobOptions
): () => void {
  const stops = [
    every("notifications", NOTIFICATION_INTERVAL_MS, () =>
      runNotificationJob(db, publish)
    ),
    every("scheduled", SCHEDULED_INTERVAL_MS, () =>
      runScheduledJobs(db, publish, options)
    ),
    every("webhooks", WEBHOOK_INTERVAL_MS, () => runWebhookJob(db, options)),
    every("attachment cleanup", ATTACHMENT_CLEANUP_INTERVAL_MS, async () => {
      const result = await cleanUpAttachments(db, options.storage);
      if (result.deleted > 0 || result.failed > 0) {
        console.log(
          `[jobs] attachment cleanup: ${result.deleted} removed, ${result.failed} to retry`
        );
      }
    }),
    every("automations", NOTIFICATION_INTERVAL_MS, () =>
      runAutomationJob(db, publish)
    ),
  ];
  return () => {
    for (const stop of stops) {
      stop();
    }
  };
}
