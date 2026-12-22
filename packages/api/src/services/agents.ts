import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { member, user } from "@track0/db/schema/auth";
import {
  agent,
  apiKey,
  issue,
  issueEvent,
  notificationSetting,
} from "@track0/db/schema/tracker";
import { and, asc, eq, isNull, sql } from "drizzle-orm";

import { createApiKey } from "./api-keys";
import { notFound } from "./errors";
import type { Executor, WorkspaceRole } from "./workspaces";

/**
 * Agents get an address on the reserved .invalid domain: it can't receive
 * mail or belong to a real account, and the email column must be unique.
 */
const AGENT_EMAIL_DOMAIN = "agents.track0.invalid";

export function assertCanManageAgents(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can manage agents",
    });
  }
}

/** The workspace's agents that haven't been removed, with key counts. */
export function listAgents(db: Executor, workspaceId: string) {
  return db
    .select({
      id: agent.userId,
      name: user.name,
      description: agent.description,
      createdAt: agent.createdAt,
      activeKeys: sql<number>`(
        select count(*)::int from ${apiKey}
        where ${apiKey.userId} = ${agent.userId}
          and ${apiKey.revokedAt} is null
      )`,
    })
    .from(agent)
    .innerJoin(user, eq(user.id, agent.userId))
    .where(and(eq(agent.workspaceId, workspaceId), isNull(agent.removedAt)))
    .orderBy(asc(user.name));
}

async function findAgent(db: Executor, workspaceId: string, agentId: string) {
  const [row] = await db
    .select({ id: agent.userId })
    .from(agent)
    .where(
      and(
        eq(agent.userId, agentId),
        eq(agent.workspaceId, workspaceId),
        isNull(agent.removedAt)
      )
    )
    .limit(1);
  if (!row) {
    throw notFound("Agent");
  }
  return row;
}

export interface CreateAgentInput {
  actorId: string;
  description?: string;
  name: string;
  workspaceId: string;
}

/**
 * Adds an agent: a user with no way to sign in, made a member of the
 * workspace so it can be assigned issues and hear about them.
 */
export function createAgent(db: Database, input: CreateAgentInput) {
  return db.transaction(async (tx) => {
    const id = randomUUID();
    const now = new Date();
    await tx.insert(user).values({
      id,
      name: input.name,
      email: `agent-${id}@${AGENT_EMAIL_DOMAIN}`,
      emailVerified: false,
    });
    await tx.insert(member).values({
      id: randomUUID(),
      organizationId: input.workspaceId,
      userId: id,
      role: "member",
      createdAt: now,
    });
    // Agents read their inbox through the API; they get no email.
    await tx.insert(notificationSetting).values({
      userId: id,
      emailDigest: "off",
    });
    const [created] = await tx
      .insert(agent)
      .values({
        userId: id,
        workspaceId: input.workspaceId,
        description: input.description ?? null,
        createdById: input.actorId,
      })
      .returning({ createdAt: agent.createdAt });
    if (!created) {
      throw new Error("Agent insert returned no row");
    }
    return {
      id,
      name: input.name,
      description: input.description ?? null,
      createdAt: created.createdAt,
      activeKeys: 0,
    };
  });
}

export async function updateAgent(
  db: Database,
  input: {
    agentId: string;
    description?: string | null;
    name?: string;
    workspaceId: string;
  }
) {
  await findAgent(db, input.workspaceId, input.agentId);
  await db.transaction(async (tx) => {
    if (input.name !== undefined) {
      await tx
        .update(user)
        .set({ name: input.name })
        .where(eq(user.id, input.agentId));
    }
    if (input.description !== undefined) {
      await tx
        .update(agent)
        .set({ description: input.description })
        .where(eq(agent.userId, input.agentId));
    }
  });
  return { id: input.agentId };
}

/**
 * Removes an agent from the workspace: revokes its keys, unassigns its
 * open issues and ends its membership. The user row stays, so comments and
 * history still show who did what.
 */
export function removeAgent(
  db: Database,
  input: { actorId: string; agentId: string; workspaceId: string }
) {
  return db.transaction(async (tx) => {
    await findAgent(tx, input.workspaceId, input.agentId);
    const now = new Date();
    await tx
      .update(apiKey)
      .set({ revokedAt: now })
      .where(and(eq(apiKey.userId, input.agentId), isNull(apiKey.revokedAt)));
    const unassigned = await tx
      .update(issue)
      .set({ assigneeId: null })
      .where(
        and(
          eq(issue.workspaceId, input.workspaceId),
          eq(issue.assigneeId, input.agentId)
        )
      )
      .returning({ id: issue.id });
    if (unassigned.length > 0) {
      await tx.insert(issueEvent).values(
        unassigned.map((row) => ({
          workspaceId: input.workspaceId,
          issueId: row.id,
          actorId: input.actorId,
          type: "assignee_changed",
          data: { from: input.agentId, to: null },
        }))
      );
    }
    await tx
      .delete(member)
      .where(
        and(
          eq(member.organizationId, input.workspaceId),
          eq(member.userId, input.agentId)
        )
      );
    await tx
      .update(agent)
      .set({ removedAt: now })
      .where(eq(agent.userId, input.agentId));
    return {
      id: input.agentId,
      unassignedIssueIds: unassigned.map((row) => row.id),
    };
  });
}

/** A key that acts as the agent. Returned once, like any API key. */
export async function createAgentKey(
  db: Database,
  input: { agentId: string; name: string; workspaceId: string }
) {
  await findAgent(db, input.workspaceId, input.agentId);
  return createApiKey(db, {
    workspaceId: input.workspaceId,
    userId: input.agentId,
    name: input.name,
  });
}

/** Whether this user is one of the workspace's agents (removed ones too). */
export async function isAgent(
  db: Executor,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  const [row] = await db
    .select({ userId: agent.userId })
    .from(agent)
    .where(and(eq(agent.userId, userId), eq(agent.workspaceId, workspaceId)))
    .limit(1);
  return row !== undefined;
}
