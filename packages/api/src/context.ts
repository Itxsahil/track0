import type { Session } from "@track0/auth";
import type { Database } from "@track0/db";

import type { Publish } from "./realtime";

export interface Context {
  db: Database;
  /** Tells open tabs in a workspace that something changed. */
  publish: Publish;
  session: Session | null;
}
