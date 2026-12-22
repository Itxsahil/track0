import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { member, user } from "@track0/db/schema/auth";
import { agent, team, teamMember } from "@track0/db/schema/tracker";
import { and, asc, eq, sql } from "drizzle-orm";

import { notFound } from "./errors";
import type { Executor, WorkspaceRole } from "./workspaces";

export function assertCanManageTeams(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can manage team access",
    });
  }
}

async function findTeam(db: Executor, workspaceId: string, teamId: string) {
  const [row] = await db
    .select({ id: team.id, private: team.private })
    .from(team)
    .where(and(eq(team.id, teamId), eq(team.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Team");
  }
  return row;
}

/** The team's members with their workspace role. */
export function listTeamMembers(
  db: Executor,
  input: { teamId: string; workspaceId: string }
) {
  return db
    .select({
      id: user.id,
      name: user.name,
      image: user.image,
      role: member.role,
      isAgent: sql<boolean>`${agent.userId} is not null`,
    })
    .from(teamMember)
    .innerJoin(user, eq(user.id, teamMember.userId))
    .innerJoin(
      member,
      and(
        eq(member.userId, teamMember.userId),
        eq(member.organizationId, teamMember.workspaceId)
      )
    )
    .leftJoin(agent, eq(agent.userId, teamMember.userId))
    .where(
      and(
        eq(teamMember.teamId, input.teamId),
        eq(teamMember.workspaceId, input.workspaceId)
      )
    )
    .orderBy(asc(user.name));
}

/** Adds a workspace member (a person, guest or agent) to the team. */
export async function addTeamMember(
  db: Database,
  input: { teamId: string; userId: string; workspaceId: string }
) {
  await findTeam(db, input.workspaceId, input.teamId);
  const [inWorkspace] = await db
    .select({ id: member.id })
    .from(member)
    .where(
      and(
        eq(member.organizationId, input.workspaceId),
        eq(member.userId, input.userId)
      )
    )
    .limit(1);
  if (!inWorkspace) {
    throw notFound("Member");
  }
  await db.insert(teamMember).values(input).onConflictDoNothing();
  return { teamId: input.teamId, userId: input.userId };
}

export async function removeTeamMember(
  db: Database,
  input: { teamId: string; userId: string; workspaceId: string }
) {
  await findTeam(db, input.workspaceId, input.teamId);
  await db
    .delete(teamMember)
    .where(
      and(
        eq(teamMember.teamId, input.teamId),
        eq(teamMember.userId, input.userId)
      )
    );
  return { teamId: input.teamId, userId: input.userId };
}

/** Makes a team private (members only) or public again. */
export async function setTeamPrivate(
  db: Database,
  input: { private: boolean; teamId: string; workspaceId: string }
) {
  await findTeam(db, input.workspaceId, input.teamId);
  const [updated] = await db
    .update(team)
    .set({ private: input.private })
    .where(eq(team.id, input.teamId))
    .returning({ id: team.id, private: team.private });
  return updated;
}
