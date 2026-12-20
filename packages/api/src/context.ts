import type { Session } from "@track0/auth";
import type { Database } from "@track0/db";

export type Context = {
  session: Session | null;
  db: Database;
};
