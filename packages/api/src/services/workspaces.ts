import type { Database } from "@track0/db";
import { member, user } from "@track0/db/schema/auth";
import { agent } from "@track0/db/schema/tracker";
import { and, asc, eq, sql } from "drizzle-orm";

/** The database, or a transaction inside it. */
export type Executor =
  Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

const WORKSPACE_ROLES = ["owner", "admin", "member", "guest"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

function isWorkspaceRole(role: string): role is WorkspaceRole {
  return WORKSPACE_ROLES.some((candidate) => candidate === role);
}

/** The user's role in the workspace, or undefined if they aren't a member. */
export async function getMemberRole(
  db: Executor,
  workspaceId: string,
  userId: string
): Promise<WorkspaceRole | undefined> {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(
      and(eq(member.organizationId, workspaceId), eq(member.userId, userId))
    )
    .limit(1);
  if (!row) {
    return;
  }
  // Better Auth stores several roles as "admin,member"; the first counts.
  // The digest query (userCanSeeTeamSql) follows the same rule.
  const [role = ""] = row.role.split(",");
  return isWorkspaceRole(role) ? role : "member";
}

export async function isMember(
  db: Executor,
  workspaceId: string,
  userId: string
): Promise<boolean> {
  return (await getMemberRole(db, workspaceId, userId)) !== undefined;
}

/**
 * Members of a workspace with their names, for pickers and avatars.
 * Agents are members too; isAgent tells them apart.
 */
export function listMembers(db: Database, workspaceId: string) {
  return db
    .select({
      id: user.id,
      /** The membership, which Better Auth changes roles by. */
      memberId: member.id,
      name: user.name,
      email: user.email,
      image: user.image,
      role: member.role,
      isAgent: sql<boolean>`${agent.userId} is not null`,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(agent, eq(agent.userId, member.userId))
    .where(eq(member.organizationId, workspaceId))
    .orderBy(asc(user.name));
}
