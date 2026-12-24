// One-time local setup: `bun run setup`.
// Safe to run again: existing .env files are kept.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { spawn } from "bun";

const APPS_WITH_ENV = ["apps/server", "apps/web"];
const EMPTY_AUTH_SECRET = /^BETTER_AUTH_SECRET=$/mu;
const DATABASE_URL_VALUE = /^DATABASE_URL=(?<url>.*)$/mu;
const ZERO_ADMIN_PASSWORD_LINE = /^ZERO_ADMIN_PASSWORD=\S/mu;

async function ensureEnvFile(app: string) {
  const envPath = `${app}/.env`;
  if (existsSync(envPath)) {
    console.log(`✓ ${envPath} already exists, leaving it as is`);
    return;
  }
  await copyFile(`${app}/.env.example`, envPath);
  console.log(`✓ Created ${envPath} from .env.example`);
}

await Promise.all(APPS_WITH_ENV.map(ensureEnvFile));

// docker-compose.yml reads .env next to it, and zero-cache needs a
// password for its inspector and stats.
const composeEnvPath = ".env";
const composeEnv = existsSync(composeEnvPath)
  ? await readFile(composeEnvPath, "utf8")
  : "";
if (!ZERO_ADMIN_PASSWORD_LINE.test(composeEnv)) {
  const password = randomBytes(24).toString("base64url");
  const separator = composeEnv === "" || composeEnv.endsWith("\n") ? "" : "\n";
  await writeFile(
    composeEnvPath,
    `${composeEnv}${separator}ZERO_ADMIN_PASSWORD=${password}\n`
  );
  console.log(`✓ Generated ZERO_ADMIN_PASSWORD in ${composeEnvPath}`);
}

const serverEnvPath = "apps/server/.env";
let serverEnv = await readFile(serverEnvPath, "utf8");
if (EMPTY_AUTH_SECRET.test(serverEnv)) {
  const secret = randomBytes(32).toString("base64url");
  serverEnv = serverEnv.replace(
    EMPTY_AUTH_SECRET,
    `BETTER_AUTH_SECRET=${secret}`
  );
  await writeFile(serverEnvPath, serverEnv);
  console.log(`✓ Generated BETTER_AUTH_SECRET in ${serverEnvPath}`);
}

const databaseUrl = DATABASE_URL_VALUE.exec(serverEnv)?.groups?.url?.trim();
if (!databaseUrl) {
  console.log(
    `\n→ Set DATABASE_URL in ${serverEnvPath} to your Postgres database, then run this again.`
  );
  process.exit(0);
}

console.log("… Pushing the database schema");
// Inherit the terminal so prompts (such as drizzle-kit's) still work.
const push = spawn(["bun", "run", "--filter", "@track0/db", "db:push"], {
  stdio: ["inherit", "inherit", "inherit"],
});
const exitCode = await push.exited;
if (exitCode !== 0) {
  console.error(`✗ Schema push failed (exit ${exitCode})`);
  process.exit(exitCode);
}

console.log("\n✓ Ready. Start the apps with: bun run dev");
