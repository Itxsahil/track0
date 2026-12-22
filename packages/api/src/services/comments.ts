import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { user } from "@track0/db/schema/auth";
import {
  automation,
  comment,
  issue,
  issueEvent,
} from "@track0/db/schema/tracker";
import { and, asc, eq, sql } from "drizzle-orm";

import { notFound } from "./errors";
import type { WorkspaceRole } from "./workspaces";

const commentFields = {
  id: comment.id,
  issueId: comment.issueId,
  body: comment.body,
  createdAt: comment.createdAt,
  updatedAt: comment.updatedAt,
  author: { id: user.id, name: user.name, image: user.image },
  /** Set for comments an automation posted (they have no author). */
  automationName: sql<
    string | null
  >`(select ${automation.name} from ${automation} where ${automation.id} = ${comment.automationId})`,
};

async function getComment(db: Database, workspaceId: string, id: string) {
  const [row] = await db
    .select({ ...commentFields, authorId: comment.authorId })
    .from(comment)
    .leftJoin(user, eq(user.id, comment.authorId))
    .where(and(eq(comment.id, id), eq(comment.workspaceId, workspaceId)))
    .limit(1);
  if (!row) {
    throw notFound("Comment");
  }
  return row;
}

export function listComments(
  db: Database,
  workspaceId: string,
  issueId: string
) {
  return db
    .select(commentFields)
    .from(comment)
    .leftJoin(user, eq(user.id, comment.authorId))
    .where(
      and(eq(comment.workspaceId, workspaceId), eq(comment.issueId, issueId))
    )
    .orderBy(asc(comment.createdAt), asc(comment.id));
}

export interface CreateCommentInput {
  /** Null when an automation posts it. */
  authorId: string | null;
  /** The automation posting it, shown in place of an author. */
  automationId?: string;
  body: string;
  /** Added to the "commented" event's data. */
  eventData?: Record<string, unknown>;
  issueId: string;
  workspaceId: string;
}

export async function createComment(db: Database, input: CreateCommentInput) {
  const id = await db.transaction(async (tx) => {
    const [parent] = await tx
      .select({ id: issue.id })
      .from(issue)
      .where(
        and(
          eq(issue.id, input.issueId),
          eq(issue.workspaceId, input.workspaceId)
        )
      )
      .limit(1);
    if (!parent) {
      throw notFound("Issue");
    }
    const [created] = await tx
      .insert(comment)
      .values({
        workspaceId: input.workspaceId,
        issueId: input.issueId,
        authorId: input.authorId,
        automationId: input.automationId ?? null,
        body: input.body,
      })
      .returning({ id: comment.id });
    if (!created) {
      throw new Error("Comment insert returned no row");
    }
    // Notifications read issue_event; the activity feed shows the comment
    // itself and skips this event.
    await tx.insert(issueEvent).values({
      workspaceId: input.workspaceId,
      issueId: input.issueId,
      actorId: input.authorId,
      type: "commented",
      data: { commentId: created.id, ...input.eventData },
    });
    return created.id;
  });
  return getComment(db, input.workspaceId, id);
}

export interface ChangeCommentInput {
  actorId: string;
  actorRole: WorkspaceRole;
  commentId: string;
  workspaceId: string;
}

/** Authors can edit their comments; nobody else can. */
export async function updateComment(
  db: Database,
  input: Omit<ChangeCommentInput, "actorRole"> & { body: string }
) {
  const existing = await getComment(db, input.workspaceId, input.commentId);
  if (existing.authorId !== input.actorId) {
    throw new ORPCError("FORBIDDEN", {
      message: "You can only edit your own comments",
    });
  }
  await db
    .update(comment)
    .set({ body: input.body })
    .where(eq(comment.id, existing.id));
  return getComment(db, input.workspaceId, existing.id);
}

/** Authors, admins and owners can delete a comment. */
export async function deleteComment(db: Database, input: ChangeCommentInput) {
  const existing = await getComment(db, input.workspaceId, input.commentId);
  const isModerator =
    input.actorRole === "owner" || input.actorRole === "admin";
  if (existing.authorId !== input.actorId && !isModerator) {
    throw new ORPCError("FORBIDDEN", {
      message: "You can only delete your own comments",
    });
  }
  await db.delete(comment).where(eq(comment.id, existing.id));
  return { id: existing.id, issueId: existing.issueId };
}
