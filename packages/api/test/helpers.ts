import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Session } from "@track0/auth";
import { createDb } from "@track0/db";
import { member, organization, user } from "@track0/db/schema/auth";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";

import type { Context } from "../src/context";

/**
 * Tests run against their own database, created by the dev Postgres init
 * script (docker-compose.dev.yml). They never touch dev data.
 */
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgresql://postgres:password@localhost:5432/track0_test";

export const db = createDb({ DATABASE_URL: TEST_DATABASE_URL });

const migrationsFolder = fileURLToPath(
  new URL("../../db/src/migrations", import.meta.url)
);

/** Rebuilds the test database from the migrations. Run once per test file. */
export async function migrateFresh() {
  await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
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

/** The API context a signed-in request from this user would get. */
export function contextFor(signedIn: TestUser | null): Context {
  if (!signedIn) {
    return { db, session: null };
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
    },
  };
  return { db, session };
}
