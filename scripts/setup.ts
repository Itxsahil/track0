// One-time local setup: `bun run setup`.
// Safe to run again: existing .env files and data are kept.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { spawn } from "bun";

const APPS_WITH_ENV = ["apps/server", "apps/web"];
const EMPTY_AUTH_SECRET = /^BETTER_AUTH_SECRET=$/mu;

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

const serverEnvPath = "apps/server/.env";
const serverEnv = await readFile(serverEnvPath, "utf8");
if (EMPTY_AUTH_SECRET.test(serverEnv)) {
  const secret = randomBytes(32).toString("base64url");
  await writeFile(
    serverEnvPath,
    serverEnv.replace(EMPTY_AUTH_SECRET, `BETTER_AUTH_SECRET=${secret}`)
  );
  console.log(`✓ Generated BETTER_AUTH_SECRET in ${serverEnvPath}`);
}

// Inherit the terminal so prompts (such as drizzle-kit's) still work.
async function run(cmd: string[]) {
  const proc = spawn(cmd, { stdio: ["inherit", "inherit", "inherit"] });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    console.error(`✗ Failed (exit ${exitCode}): ${cmd.join(" ")}`);
    process.exit(exitCode);
  }
}

console.log("… Starting Postgres (docker-compose.dev.yml)");
await run([
  "docker",
  "compose",
  "-f",
  "docker-compose.dev.yml",
  "up",
  "-d",
  "--wait",
]);

console.log("… Pushing the database schema");
await run(["bun", "run", "--filter", "@track0/db", "db:push"]);

console.log("\n✓ Ready. Start the apps with: bun run dev");
