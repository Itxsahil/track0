import { createHash, randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { Session } from "@track0/auth";
import type { Database } from "@track0/db";
import { user } from "@track0/db/schema/auth";
import { apiKey } from "@track0/db/schema/tracker";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";

import { notFound } from "./errors";
import type { Executor, WorkspaceRole } from "./workspaces";

const KEY_PREFIX = "t0_";
const KEY_BYTES = 32;
/** How many characters of the key the UI shows to tell keys apart. */
const SHOWN_LENGTH = KEY_PREFIX.length + 8;
/** lastUsedAt is refreshed at most this often, not on every request. */
const LAST_USED_RESOLUTION_MS = 60_000;

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function isAdmin(role: WorkspaceRole) {
  return role === "owner" || role === "admin";
}

const listedFields = {
  id: apiKey.id,
  name: apiKey.name,
  prefix: apiKey.prefix,
  userId: apiKey.userId,
  userName: user.name,
  createdAt: apiKey.createdAt,
  lastUsedAt: apiKey.lastUsedAt,
};

/**
 * Keys that still work. Members see their own; owners and admins see every
 * key in the workspace, so they can revoke one that leaked.
 */
export function listApiKeys(
  db: Executor,
  input: { role: WorkspaceRole; userId: string; workspaceId: string }
) {
  const filters = [
    eq(apiKey.workspaceId, input.workspaceId),
    isNull(apiKey.revokedAt),
  ];
  if (!isAdmin(input.role)) {
    filters.push(eq(apiKey.userId, input.userId));
  }
  return db
    .select(listedFields)
    .from(apiKey)
    .innerJoin(user, eq(user.id, apiKey.userId))
    .where(and(...filters))
    .orderBy(desc(apiKey.createdAt));
}

/** Creates a key and returns it once; only its hash is kept. */
export async function createApiKey(
  db: Executor,
  input: { name: string; userId: string; workspaceId: string }
) {
  const secret = `${KEY_PREFIX}${randomBytes(KEY_BYTES).toString("base64url")}`;
  const [created] = await db
    .insert(apiKey)
    .values({
      workspaceId: input.workspaceId,
      userId: input.userId,
      name: input.name,
      prefix: secret.slice(0, SHOWN_LENGTH),
      keyHash: hashApiKey(secret),
    })
    .returning({
      id: apiKey.id,
      name: apiKey.name,
      prefix: apiKey.prefix,
      createdAt: apiKey.createdAt,
    });
  if (!created) {
    throw new Error("API key insert returned no row");
  }
  return { ...created, secret };
}

/** The key's owner can revoke it, and so can workspace owners and admins. */
export async function revokeApiKey(
  db: Executor,
  input: {
    id: string;
    role: WorkspaceRole;
    userId: string;
    workspaceId: string;
  }
) {
  const filters = [
    eq(apiKey.id, input.id),
    eq(apiKey.workspaceId, input.workspaceId),
    isNull(apiKey.revokedAt),
  ];
  if (!isAdmin(input.role)) {
    filters.push(eq(apiKey.userId, input.userId));
  }
  const [revoked] = await db
    .update(apiKey)
    .set({ revokedAt: new Date() })
    .where(and(...filters))
    .returning({ id: apiKey.id, name: apiKey.name, prefix: apiKey.prefix });
  if (!revoked) {
    throw notFound("API key");
  }
  return revoked;
}

export interface ApiKeyIdentity {
  apiKey: { id: string; workspaceId: string };
  session: Session;
}

const BEARER = /^Bearer\s+(?<token>\S+)$/iu;

/** The key in an `Authorization: Bearer t0_…` header, if there is one. */
export function apiKeyFromHeaders(headers: Headers): string | null {
  const token = BEARER.exec(headers.get("authorization") ?? "")?.groups?.token;
  return token?.startsWith(KEY_PREFIX) ? token : null;
}

/**
 * Looks up a key and returns who it acts as, or null if it's unknown or
 * revoked. The workspace it belongs to is enforced by
 * requireWorkspaceMember.
 */
export async function authenticateApiKey(
  db: Database,
  key: string,
  now = new Date()
): Promise<ApiKeyIdentity | null> {
  const [row] = await db
    .select({ key: apiKey, owner: user })
    .from(apiKey)
    .innerJoin(user, eq(user.id, apiKey.userId))
    .where(and(eq(apiKey.keyHash, hashApiKey(key)), isNull(apiKey.revokedAt)))
    .limit(1);
  if (!row) {
    return null;
  }
  await db
    .update(apiKey)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(apiKey.id, row.key.id),
        or(
          isNull(apiKey.lastUsedAt),
          lt(
            apiKey.lastUsedAt,
            new Date(now.getTime() - LAST_USED_RESOLUTION_MS)
          )
        )
      )
    );
  return {
    apiKey: { id: row.key.id, workspaceId: row.key.workspaceId },
    // The same shape a browser session has, so every procedure works
    // unchanged. It lives only for this request.
    session: {
      user: row.owner,
      session: {
        id: `api-key:${row.key.id}`,
        token: "",
        userId: row.owner.id,
        expiresAt: now,
        createdAt: row.key.createdAt,
        updatedAt: now,
        ipAddress: null,
        userAgent: null,
        activeOrganizationId: row.key.workspaceId,
      },
    },
  };
}

/** API keys can't be used to create or revoke API keys. */
export function assertNotApiKey(apiKeyInUse: unknown) {
  if (apiKeyInUse) {
    throw new ORPCError("FORBIDDEN", {
      message: "Manage API keys from the track0 app, not with an API key",
    });
  }
}
