import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { team, teamMember, workflowState } from "@track0/db/schema/tracker";
import { and, asc, eq } from "drizzle-orm";

import { isUniqueViolation } from "./errors";

type StateCategory = (typeof workflowState.$inferInsert)["category"];

/** Workflow every new team starts with. Teams can rename or add states. */
export const DEFAULT_STATES: readonly {
  name: string;
  category: StateCategory;
  color: string;
}[] = [
  { name: "Backlog", category: "backlog", color: "#95a2b3" },
  { name: "Todo", category: "unstarted", color: "#e2e2e2" },
  { name: "In Progress", category: "started", color: "#f2c94c" },
  { name: "In Review", category: "started", color: "#5e6ad2" },
  { name: "Done", category: "completed", color: "#4cb782" },
  { name: "Canceled", category: "canceled", color: "#95a2b3" },
  { name: "Duplicate", category: "canceled", color: "#95a2b3" },
];

export interface CreateTeamInput {
  /** Joins the team, so whoever makes a private team can still see it. */
  creatorId?: string;
  key: string;
  name: string;
  private?: boolean;
  /** IANA time zone for the team's cycles; UTC when not given. */
  timeZone?: string;
  workspaceId: string;
}

export function createTeam(db: Database, input: CreateTeamInput) {
  return db
    .transaction(async (tx) => {
      const [created] = await tx
        .insert(team)
        .values({
          workspaceId: input.workspaceId,
          key: input.key,
          name: input.name,
          private: input.private ?? false,
          ...(input.timeZone ? { timeZone: input.timeZone } : {}),
        })
        .returning();
      if (!created) {
        throw new Error("Team insert returned no row");
      }
      if (input.creatorId) {
        await tx.insert(teamMember).values({
          teamId: created.id,
          userId: input.creatorId,
          workspaceId: input.workspaceId,
        });
      }
      const states = await tx
        .insert(workflowState)
        .values(
          DEFAULT_STATES.map((state, position) => ({
            ...state,
            position,
            teamId: created.id,
            workspaceId: input.workspaceId,
          }))
        )
        .returning();
      return { ...created, states };
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw new ORPCError("CONFLICT", {
          message: `A team with key ${input.key} already exists in this workspace`,
        });
      }
      throw error;
    });
}

export function listTeams(db: Database, workspaceId: string) {
  return db
    .select()
    .from(team)
    .where(eq(team.workspaceId, workspaceId))
    .orderBy(asc(team.name));
}

export function listStates(db: Database, workspaceId: string, teamId: string) {
  return db
    .select()
    .from(workflowState)
    .where(
      and(
        eq(workflowState.workspaceId, workspaceId),
        eq(workflowState.teamId, teamId)
      )
    )
    .orderBy(asc(workflowState.position));
}
