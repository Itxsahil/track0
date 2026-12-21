import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  createView,
  deleteView,
  listViews,
  updateView,
} from "../services/views";

const workspaceId = z.string().min(1);
const name = z.string().trim().min(1).max(80);
const query = z.string().max(1000);

export const viewsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listViews(context.db, input.workspaceId, context.session.user.id)
    ),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        name,
        query,
        teamId: z.uuid().nullable().optional(),
        shared: z.boolean().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const created = await createView(context.db, {
        ...input,
        ownerId: context.session.user.id,
      });
      if (created.shared) {
        context.publish(input.workspaceId, {
          entity: "view",
          action: "created",
          id: created.id,
          actorId: context.session.user.id,
        });
      }
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        viewId: z.uuid(),
        name: name.optional(),
        query: query.optional(),
        shared: z.boolean().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const updated = await updateView(context.db, {
        ...input,
        userId: context.session.user.id,
        role: context.workspaceRole,
      });
      context.publish(input.workspaceId, {
        entity: "view",
        action: "updated",
        id: updated.id,
        actorId: context.session.user.id,
      });
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, viewId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const deleted = await deleteView(context.db, {
        ...input,
        userId: context.session.user.id,
        role: context.workspaceRole,
      });
      context.publish(input.workspaceId, {
        entity: "view",
        action: "deleted",
        id: deleted.id,
        actorId: context.session.user.id,
      });
      return deleted;
    }),
};
