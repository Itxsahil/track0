import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import type { DatabaseConfig } from "./config";
import { relations } from "./relations";

export function createDb(env: DatabaseConfig) {
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  // An idle connection can drop at any time: Postgres restarts, a proxy
  // times it out, the network blips. The pool reports that as an "error"
  // event, and an "error" event nobody listens to ends the process. With a
  // listener, the pool just discards that connection and opens a new one
  // for the next query.
  pool.on("error", (error) => {
    console.warn(`Postgres connection dropped: ${error.message}`);
  });
  return drizzle({ client: pool, relations });
}

export type Database = ReturnType<typeof createDb>;
