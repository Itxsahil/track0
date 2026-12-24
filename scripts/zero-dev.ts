// Runs zero-cache, Zero's sync server, for local development:
// `bun run dev:zero`. It needs Node.js 22 or newer (zero-cache's SQLite
// module is built for Node) and Postgres started with wal_level=logical.
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Glob, SQL, spawn } from "bun";

const DATABASE_URL_VALUE = /^DATABASE_URL=(?<url>.*)$/mu;
const PUBLICATION = "track0_zero";
const ZERO_CLI =
  "packages/zero/node_modules/@rocicorp/zero/out/zero/src/cli.js";
const REPLICA_DIR = ".zero";

const serverEnv = await readFile("apps/server/.env", "utf8").catch(() => "");
const databaseUrl =
  process.env.DATABASE_URL ??
  DATABASE_URL_VALUE.exec(serverEnv)?.groups?.url?.trim();
if (!databaseUrl) {
  console.error(
    "✗ Set DATABASE_URL in apps/server/.env first (bun run setup)."
  );
  process.exit(1);
}

const db = new SQL(databaseUrl);
const [wal] = await db`show wal_level`;
if (wal?.wal_level !== "logical") {
  console.error(
    `✗ Postgres runs with wal_level=${wal?.wal_level}. Zero needs logical replication: set wal_level = logical (postgresql.conf, or "-c wal_level=logical"), then restart Postgres.`
  );
  process.exit(1);
}

// `bun run setup` pushes the schema without running migrations, so the
// publication may be missing. Create it from the migration that defines it.
const [publication] =
  await db`select 1 as found from pg_publication where pubname = ${PUBLICATION}`;
if (!publication) {
  const migrations = fileURLToPath(
    new URL("../packages/db/src/migrations", import.meta.url)
  );
  const glob = new Glob("*_zero_publication/migration.sql");
  const [file] = await Array.fromAsync(glob.scan(migrations));
  if (!file) {
    console.error("✗ Couldn't find the zero_publication migration.");
    process.exit(1);
  }
  await db.unsafe(await readFile(`${migrations}/${file}`, "utf8"));
  console.log(`✓ Created the ${PUBLICATION} publication`);
}
await db.close();

if (!existsSync(ZERO_CLI)) {
  console.error("✗ zero-cache isn't installed. Run bun install first.");
  process.exit(1);
}
await mkdir(REPLICA_DIR, { recursive: true });

const zeroCache = spawn(["node", ZERO_CLI], {
  stdio: ["inherit", "inherit", "inherit"],
  env: {
    ...process.env,
    // Development mode: no admin password needed for the inspector.
    NODE_ENV: "development",
    ZERO_UPSTREAM_DB: databaseUrl,
    ZERO_REPLICA_FILE: `${REPLICA_DIR}/replica.db`,
    ZERO_APP_ID: "track0",
    ZERO_APP_PUBLICATIONS: PUBLICATION,
    ZERO_QUERY_URL: "http://localhost:3000/zero/query",
    ZERO_MUTATE_URL: "http://localhost:3000/zero/mutate",
    ZERO_LOG_LEVEL: process.env.ZERO_LOG_LEVEL ?? "info",
  },
});
process.exit(await zeroCache.exited);
