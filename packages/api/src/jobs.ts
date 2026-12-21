import type { Database } from "@track0/db";

import type { Publish } from "./realtime";
import type { RolloverResult } from "./services/cycles";
import { planCyclesForAllTeams, rolloverDueCycles } from "./services/cycles";

function publishResults(publish: Publish, results: RolloverResult[]) {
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

/** One pass of the time-based work: closing ended cycles, planning new ones. */
export async function runScheduledJobs(
  db: Database,
  publish: Publish,
  now = new Date()
) {
  publishResults(publish, await rolloverDueCycles(db, now));
  publishResults(publish, await planCyclesForAllTeams(db, now));
}

const DEFAULT_INTERVAL_MS = 60_000;

/**
 * Runs the scheduled jobs once a minute in this process. Every job is safe
 * to run from several servers at once (they lock the rows they change).
 * Returns a function that stops the timer.
 */
export function startScheduledJobs(
  db: Database,
  publish: Publish,
  intervalMs = DEFAULT_INTERVAL_MS
): () => void {
  let running = false;
  const tick = async () => {
    // Skip a tick if the last one is still going.
    if (running) {
      return;
    }
    running = true;
    try {
      await runScheduledJobs(db, publish);
    } catch (error) {
      console.error("[jobs] scheduled run failed", error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  tick();
  return () => clearInterval(timer);
}
