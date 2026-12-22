import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { label, team } from "@track0/db/schema/tracker";
import { and, asc, eq, isNull, or } from "drizzle-orm";

import { isUniqueViolation, notFound } from "./errors";

function conflict(name: string) {
  return new ORPCError("CONFLICT", {
    message: `A label named "${name}" already exists here`,
  });
}

/**
 * Labels usable in a workspace: workspace-wide ones, plus one team's own
 * labels when teamId is given (or every team's when it isn't).
 */
export function listLabels(db: Database, workspaceId: string, teamId?: string) {
  const scope = teamId
    ? or(isNull(label.teamId), eq(label.teamId, teamId))
    : undefined;
  return db
    .select()
    .from(label)
    .where(and(eq(label.workspaceId, workspaceId), scope))
    .orderBy(asc(label.name));
}

export interface CreateLabelInput {
  color: string;
  name: string;
  /** Omit for a workspace-wide label. */
  teamId?: string | null;
  workspaceId: string;
}

export async function createLabel(db: Database, input: CreateLabelInput) {
  if (input.teamId) {
    const [owner] = await db
      .select({ id: team.id })
      .from(team)
      .where(
        and(eq(team.id, input.teamId), eq(team.workspaceId, input.workspaceId))
      )
      .limit(1);
    if (!owner) {
      throw notFound("Team");
    }
  }
  try {
    const [created] = await db
      .insert(label)
      .values({
        workspaceId: input.workspaceId,
        teamId: input.teamId ?? null,
        name: input.name,
        color: input.color,
      })
      .returning();
    if (!created) {
      throw new Error("Label insert returned no row");
    }
    return created;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict(input.name);
    }
    throw error;
  }
}

export interface UpdateLabelInput {
  color?: string;
  labelId: string;
  name?: string;
  workspaceId: string;
}

export async function updateLabel(db: Database, input: UpdateLabelInput) {
  try {
    const [updated] = await db
      .update(label)
      .set({ name: input.name, color: input.color })
      .where(
        and(
          eq(label.id, input.labelId),
          eq(label.workspaceId, input.workspaceId)
        )
      )
      .returning();
    if (!updated) {
      throw notFound("Label");
    }
    return updated;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict(input.name ?? "");
    }
    throw error;
  }
}

/** Deleting a label also removes it from every issue that has it. */
export async function deleteLabel(
  db: Database,
  workspaceId: string,
  labelId: string
) {
  const [deleted] = await db
    .delete(label)
    .where(and(eq(label.id, labelId), eq(label.workspaceId, workspaceId)))
    .returning({ id: label.id, teamId: label.teamId, name: label.name });
  if (!deleted) {
    throw notFound("Label");
  }
  return deleted;
}
