import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  createLabel,
  deleteLabel,
  listLabels,
  updateLabel,
} from "../services/labels";

const workspaceId = z.string().min(1);
const name = z.string().trim().min(1).max(50);
const color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/iu, "A hex color such as #5e6ad2");

export const labelsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid().optional() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listLabels(context.db, input.workspaceId, input.teamId)
    ),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        name,
        color,
        teamId: z.uuid().nullable().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const created = await createLabel(context.db, input);
      context.publish(input.workspaceId, {
        entity: "label",
        action: "created",
        id: created.id,
        actorId: context.session.user.id,
      });
      return created;
    }),

  update: protectedProcedure
    .input(
      z
        .object({
          workspaceId,
          labelId: z.uuid(),
          name: name.optional(),
          color: color.optional(),
        })
        .refine((value) => value.name || value.color, {
          message: "Change the name, the color or both",
        })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const updated = await updateLabel(context.db, input);
      context.publish(input.workspaceId, {
        entity: "label",
        action: "updated",
        id: updated.id,
        actorId: context.session.user.id,
      });
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, labelId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const deleted = await deleteLabel(
        context.db,
        input.workspaceId,
        input.labelId
      );
      context.publish(input.workspaceId, {
        entity: "label",
        action: "deleted",
        id: deleted.id,
        actorId: context.session.user.id,
      });
      return deleted;
    }),
};
