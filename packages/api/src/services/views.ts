import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { savedView, team } from "@track0/db/schema/tracker";
import { and, asc, eq, or } from "drizzle-orm";
import { MAX_QUERY_LENGTH } from "../tql";

import { notFound } from "./errors";
import type { Executor, WorkspaceRole } from "./workspaces";

/** Filter names a view may keep; anything else in a query is dropped. */
const VIEW_PARAMS = ["assignee", "priority", "label", "q", "view"] as const;
const MAX_VALUE_LENGTH = 100;

/** Keeps only known filters, in a fixed order, so equal views compare equal. */
export function normalizeViewQuery(query: string): string {
  const given = new URLSearchParams(query);
  const kept = new URLSearchParams();
  for (const name of VIEW_PARAMS) {
    const value = given.get(name);
    // q is a TQL query, which can be longer than the other values.
    const limit = name === "q" ? MAX_QUERY_LENGTH : MAX_VALUE_LENGTH;
    if (value && value.length <= limit) {
      kept.set(name, value);
    }
  }
  return kept.toString();
}

const viewFields = {
  id: savedView.id,
  name: savedView.name,
  teamId: savedView.teamId,
  query: savedView.query,
  shared: savedView.shared,
  ownerId: savedView.ownerId,
  createdAt: savedView.createdAt,
  updatedAt: savedView.updatedAt,
};

/** Shared views plus the person's own private ones. */
export function listViews(db: Executor, workspaceId: string, userId: string) {
  return db
    .select(viewFields)
    .from(savedView)
    .where(
      and(
        eq(savedView.workspaceId, workspaceId),
        or(eq(savedView.shared, true), eq(savedView.ownerId, userId))
      )
    )
    .orderBy(asc(savedView.name), asc(savedView.id));
}

async function assertTeam(
  db: Executor,
  workspaceId: string,
  teamId: string | null | undefined
) {
  if (!teamId) {
    return;
  }
  const [row] = await db
    .select({ id: team.id })
    .from(team)
    .where(and(eq(team.id, teamId), eq(team.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Team");
  }
}

export interface CreateViewInput {
  name: string;
  ownerId: string;
  query: string;
  shared?: boolean;
  teamId?: string | null;
  workspaceId: string;
}

export async function createView(db: Database, input: CreateViewInput) {
  await assertTeam(db, input.workspaceId, input.teamId);
  const [created] = await db
    .insert(savedView)
    .values({
      workspaceId: input.workspaceId,
      ownerId: input.ownerId,
      name: input.name,
      teamId: input.teamId ?? null,
      query: normalizeViewQuery(input.query),
      shared: input.shared ?? true,
    })
    .returning(viewFields);
  if (!created) {
    throw new Error("View insert returned no row");
  }
  return created;
}

/**
 * Finds a view the person may see, and checks they may change it: its
 * owner can, and so can workspace owners and admins for shared views.
 */
async function findEditableView(
  db: Executor,
  input: {
    role: WorkspaceRole;
    userId: string;
    viewId: string;
    workspaceId: string;
  }
) {
  const [row] = await db
    .select(viewFields)
    .from(savedView)
    .where(
      and(
        eq(savedView.id, input.viewId),
        eq(savedView.workspaceId, input.workspaceId),
        or(eq(savedView.shared, true), eq(savedView.ownerId, input.userId))
      )
    )
    .limit(1);
  if (!row) {
    throw notFound("View");
  }
  const isOwner = row.ownerId === input.userId;
  const isAdmin = input.role === "owner" || input.role === "admin";
  if (!(isOwner || (row.shared && isAdmin))) {
    throw new ORPCError("FORBIDDEN", {
      message: "Only the view's owner or a workspace admin can change it",
    });
  }
  return row;
}

export interface UpdateViewInput {
  name?: string;
  query?: string;
  role: WorkspaceRole;
  shared?: boolean;
  userId: string;
  viewId: string;
  workspaceId: string;
}

export async function updateView(db: Database, input: UpdateViewInput) {
  const current = await findEditableView(db, input);
  const [updated] = await db
    .update(savedView)
    .set({
      name: input.name ?? current.name,
      query:
        input.query === undefined
          ? current.query
          : normalizeViewQuery(input.query),
      shared: input.shared ?? current.shared,
    })
    .where(eq(savedView.id, current.id))
    .returning(viewFields);
  if (!updated) {
    throw notFound("View");
  }
  return updated;
}

export async function deleteView(
  db: Database,
  input: {
    role: WorkspaceRole;
    userId: string;
    viewId: string;
    workspaceId: string;
  }
) {
  const current = await findEditableView(db, input);
  await db.delete(savedView).where(eq(savedView.id, current.id));
  return {
    id: current.id,
    teamId: current.teamId,
    shared: current.shared,
    ownerId: current.ownerId,
  };
}
