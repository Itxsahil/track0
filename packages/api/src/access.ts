import { ORPCError } from "@orpc/server";
import { member } from "@track0/db/schema/auth";
import {
  comment,
  issue,
  label,
  team,
  teamMember,
} from "@track0/db/schema/tracker";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { and, eq, inArray, isNotNull, not, or, sql } from "drizzle-orm";

import type { Executor, WorkspaceRole } from "./services/workspaces";

/**
 * Which teams someone can see in a workspace. Owners and admins see all
 * of them. Members see every public team and the private teams they
 * belong to. Guests see only the teams they belong to.
 */
export interface TeamAccess {
  /** True for owners and admins: every team, teamIds unused. */
  all: boolean;
  role: WorkspaceRole;
  teamIds: string[];
}

export async function loadTeamAccess(
  db: Executor,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole
): Promise<TeamAccess> {
  if (role === "owner" || role === "admin") {
    return { all: true, role, teamIds: [] };
  }
  if (role === "guest") {
    const rows = await db
      .select({ id: teamMember.teamId })
      .from(teamMember)
      .where(
        and(
          eq(teamMember.workspaceId, workspaceId),
          eq(teamMember.userId, userId)
        )
      );
    return { all: false, role, teamIds: rows.map((row) => row.id) };
  }
  const rows = await db
    .select({ id: team.id })
    .from(team)
    .leftJoin(
      teamMember,
      and(eq(teamMember.teamId, team.id), eq(teamMember.userId, userId))
    )
    .where(
      and(
        eq(team.workspaceId, workspaceId),
        or(not(team.private), isNotNull(teamMember.userId))
      )
    );
  return { all: false, role, teamIds: rows.map((row) => row.id) };
}

export function canSeeTeam(access: TeamAccess, teamId: string) {
  return access.all || access.teamIds.includes(teamId);
}

/**
 * The teams to filter lists by, or undefined for no filter. An empty list
 * means "no teams": callers must return nothing rather than everything.
 */
export function visibleTeamIds(access: TeamAccess): string[] | undefined {
  return access.all ? undefined : access.teamIds;
}

/** NOT_FOUND, so private teams and their issues don't reveal themselves. */
export function assertTeamVisible(access: TeamAccess, teamId: string) {
  if (!canSeeTeam(access, teamId)) {
    throw new ORPCError("NOT_FOUND", { message: "Team not found" });
  }
}

/** Checks the issue is in a team the caller can see; returns its team. */
export async function assertIssueVisible(
  db: Executor,
  access: TeamAccess,
  workspaceId: string,
  issueId: string
): Promise<string> {
  const [row] = await db
    .select({ teamId: issue.teamId })
    .from(issue)
    .where(and(eq(issue.id, issueId), eq(issue.workspaceId, workspaceId)))
    .limit(1);
  if (!(row && canSeeTeam(access, row.teamId))) {
    throw new ORPCError("NOT_FOUND", { message: "Issue not found" });
  }
  return row.teamId;
}

/** Guests work on issues; everything around them is for members. */
export function assertNotGuest(access: TeamAccess) {
  if (access.role === "guest") {
    throw new ORPCError("FORBIDDEN", {
      message: "Guests can't do that. Ask a workspace admin.",
    });
  }
}

/**
 * A WHERE condition limiting rows to the given teams: undefined means no
 * limit, and an empty list matches nothing (never everything).
 */
export function teamFilter(
  column: SQLWrapper,
  teamIds: string[] | undefined
): SQL | undefined {
  if (teamIds === undefined) {
    return;
  }
  return teamIds.length === 0 ? sql`false` : inArray(column, teamIds);
}

/** Checks the comment's issue is visible; returns the issue's id. */
export async function assertCommentVisible(
  db: Executor,
  access: TeamAccess,
  workspaceId: string,
  commentId: string
): Promise<string> {
  const [row] = await db
    .select({ issueId: comment.issueId })
    .from(comment)
    .where(and(eq(comment.id, commentId), eq(comment.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw new ORPCError("NOT_FOUND", { message: "Comment not found" });
  }
  await assertIssueVisible(db, access, workspaceId, row.issueId);
  return row.issueId;
}

/**
 * Projects span teams. Guests don't see projects; others see a project
 * with no teams or at least one team they can see.
 */
export function canSeeProject(access: TeamAccess, teamIds: string[]) {
  if (access.role === "guest") {
    return false;
  }
  return (
    access.all ||
    teamIds.length === 0 ||
    teamIds.some((teamId) => access.teamIds.includes(teamId))
  );
}

/** A label is visible if it's workspace-wide or in a visible team. */
export async function assertLabelVisible(
  db: Executor,
  access: TeamAccess,
  workspaceId: string,
  labelId: string
) {
  const [row] = await db
    .select({ teamId: label.teamId })
    .from(label)
    .where(and(eq(label.id, labelId), eq(label.workspaceId, workspaceId)))
    .limit(1);
  if (!row || (row.teamId && !canSeeTeam(access, row.teamId))) {
    throw new ORPCError("NOT_FOUND", { message: "Label not found" });
  }
}

/**
 * The same rule as loadTeamAccess, in SQL, for queries that cover many
 * people at once (such as email digests): true if the user is still in
 * the team's workspace and may see the team. The first of several roles
 * counts, as in getMemberRole.
 */
export function userCanSeeTeamSql(userId: string): SQL {
  const role = sql`split_part(${member.role}, ',', 1)`;
  return sql`exists (
    select 1 from ${member}
    where ${member.organizationId} = ${team.workspaceId}
      and ${member.userId} = ${userId}
      and (
        ${role} in ('owner', 'admin')
        or (${role} <> 'guest' and not ${team.private})
        or exists (
          select 1 from ${teamMember}
          where ${teamMember.teamId} = ${team.id}
            and ${teamMember.userId} = ${userId}
        )
      )
  )`;
}
