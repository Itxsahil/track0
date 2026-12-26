import { z } from "zod";

import { assertCommentVisible, assertIssueVisible } from "../access";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import { linkAttachments } from "../services/attachments";
import {
  createComment,
  deleteComment,
  listComments,
  updateComment,
} from "../services/comments";

const workspaceId = z.string().min(1);
const body = z.string().trim().min(1).max(20_000);

export const commentsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId, issueId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      return listComments(context.db, input.workspaceId, input.issueId);
    }),

  create: protectedProcedure
    .input(z.object({ workspaceId, issueId: z.uuid(), body }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      const authorId = context.session.user.id;
      const created = await createComment(context.db, { ...input, authorId });
      await linkAttachments(context.db, {
        actorId: authorId,
        issueId: created.issueId,
        markdown: input.body,
        workspaceId: input.workspaceId,
      });
      context.publish(input.workspaceId, {
        entity: "comment",
        action: "created",
        id: created.id,
        issueId: created.issueId,
        actorId: authorId,
      });
      return created;
    }),

  update: protectedProcedure
    .input(z.object({ workspaceId, commentId: z.uuid(), body }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertCommentVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.commentId
      );
      const actorId = context.session.user.id;
      const updated = await updateComment(context.db, { ...input, actorId });
      await linkAttachments(context.db, {
        actorId,
        issueId: updated.issueId,
        markdown: input.body,
        workspaceId: input.workspaceId,
      });
      context.publish(input.workspaceId, {
        entity: "comment",
        action: "updated",
        id: updated.id,
        issueId: updated.issueId,
        actorId,
      });
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, commentId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertCommentVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.commentId
      );
      const actorId = context.session.user.id;
      const deleted = await deleteComment(context.db, {
        ...input,
        actorId,
        actorRole: context.workspaceRole,
      });
      context.publish(input.workspaceId, {
        entity: "comment",
        action: "deleted",
        id: deleted.id,
        issueId: deleted.issueId,
        actorId,
      });
      return deleted;
    }),
};
