import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  attachmentLimits,
  completeUpload,
  createUpload,
} from "../services/attachments";

const workspaceId = z.string().min(1);

export const attachmentsRouter = {
  /** Whether uploads work on this server, and the size limits. */
  limits: protectedProcedure.handler(({ context }) =>
    attachmentLimits(context.storage)
  ),

  /**
   * Starts an upload. PUT the file to uploadUrl with the same
   * Content-Type, then call complete. Link it as path in a description
   * or comment.
   */
  createUpload: protectedProcedure
    .input(
      z.object({
        workspaceId,
        filename: z.string().trim().min(1).max(255),
        contentType: z.string().min(1).max(100),
        size: z.number().int().positive(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      createUpload(context.db, context.storage, {
        ...input,
        uploaderId: context.session.user.id,
      })
    ),

  /** Checks the uploaded file and makes the attachment ready to show. */
  complete: protectedProcedure
    .input(z.object({ workspaceId, attachmentId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const ready = await completeUpload(context.db, context.storage, {
        ...input,
        uploaderId: context.session.user.id,
      });
      return {
        id: ready.id,
        filename: ready.filename,
        contentType: ready.contentType,
        size: ready.size,
      };
    }),
};
