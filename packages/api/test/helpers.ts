import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Session } from "@track0/auth";
import { createDb } from "@track0/db";
import { member, organization, user } from "@track0/db/schema/auth";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import type { Context } from "../src/context";
import type { Publish, RealtimeEvent } from "../src/realtime";

/**
 * Each test file deletes everything in this database, so it must be a
 * separate, throwaway database. Its name has to end in "_test", so a dev or
 * production URL is refused before anything is deleted.
 */
function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      "Set TEST_DATABASE_URL to a throwaway Postgres database whose name ends in _test."
    );
  }
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith("_test")) {
    throw new Error(
      `Refusing to run tests against "${name}": the tests delete all of its data. Use a database whose name ends in _test.`
    );
  }
  return url;
}

export const db = createDb({ DATABASE_URL: testDatabaseUrl() });

const migrationsFolder = fileURLToPath(
  new URL("../../db/src/migrations", import.meta.url)
);

/** Rebuilds the test database from the migrations. Run once per test file. */
export async function migrateFresh() {
  await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
  // Publications live outside the schema, so the migration's would remain.
  await db.execute(sql`DROP PUBLICATION IF EXISTS track0_zero`);
  await db.execute(sql`CREATE SCHEMA public`);
  await migrate(db, { migrationsFolder });
}

/** Empties every table. Deleting users and workspaces cascades to the rest. */
export async function truncateAll() {
  await db.execute(sql`TRUNCATE "user", "organization" CASCADE`);
}

export async function createUser(name = "Test User") {
  const [created] = await db
    .insert(user)
    .values({
      id: randomUUID(),
      name,
      email: `${randomUUID()}@example.com`,
    })
    .returning();
  if (!created) {
    throw new Error("User insert returned no row");
  }
  return created;
}

export async function createWorkspace(ownerId: string, name = "Acme") {
  const [created] = await db
    .insert(organization)
    .values({
      id: randomUUID(),
      name,
      slug: `ws-${randomUUID()}`,
      createdAt: new Date(),
    })
    .returning();
  if (!created) {
    throw new Error("Workspace insert returned no row");
  }
  await addMember(created.id, ownerId, "owner");
  return created;
}

export async function addMember(
  workspaceId: string,
  userId: string,
  role = "member"
) {
  await db.insert(member).values({
    id: randomUUID(),
    organizationId: workspaceId,
    userId,
    role,
    createdAt: new Date(),
  });
}

type TestUser = Awaited<ReturnType<typeof createUser>>;

/** Collects published realtime events so tests can check them. */
export function recordingPublish() {
  const events: { workspaceId: string; event: RealtimeEvent }[] = [];
  const publish: Publish = (workspaceId, event) => {
    events.push({ workspaceId, event });
  };
  return { events, publish };
}

/** The API context a signed-in request from this user would get. */
export function contextFor(
  signedIn: TestUser | null,
  publish: Publish = () => undefined,
  /** How the session signed in (see Settings → Security). */
  signInMethod: string | null = null
): Context {
  if (!signedIn) {
    return { db, publish, session: null };
  }
  const now = new Date();
  const session: Session = {
    user: signedIn,
    session: {
      id: randomUUID(),
      token: randomUUID(),
      userId: signedIn.id,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
      ipAddress: null,
      userAgent: null,
      activeOrganizationId: null,
      signInMethod,
    },
  };
  return { db, publish, session };
}
