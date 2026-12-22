import { z } from "zod";

import { assertNotGuest, assertTeamVisible, canSeeTeam } from "../access";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  createView,
  deleteView,
  listViews,
  updateView,
} from "../services/views";

const workspaceId = z.string().min(1);
const name = z.string().trim().min(1).max(80);
// Room for a URL-encoded TQL query (q) next to the other filters.
const query = z.string().max(4000);

export const viewsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      // Guests don't use saved views; members see views of teams they see.
      if (context.access.role === "guest") {
        return [];
      }
      const views = await listViews(
        context.db,
        input.workspaceId,
        context.session.user.id
      );
      return views.filter(
        (view) => !view.teamId || canSeeTeam(context.access, view.teamId)
      );
    }),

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
      assertNotGuest(context.access);
      if (input.teamId) {
        assertTeamVisible(context.access, input.teamId);
      }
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
      assertNotGuest(context.access);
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
      assertNotGuest(context.access);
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
        // A private view's deletion only concerns its owner.
        ...(deleted.shared
          ? { teamId: deleted.teamId }
          : { recipientIds: deleted.ownerId ? [deleted.ownerId] : [] }),
      });
      return { id: deleted.id };
    }),
};
