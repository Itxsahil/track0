import { z } from "zod";
import {
  assertLabelVisible,
  assertNotGuest,
  assertTeamVisible,
  canSeeTeam,
} from "../access";
import { audit } from "../audit";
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
    .handler(async ({ context, input }) => {
      if (input.teamId) {
        assertTeamVisible(context.access, input.teamId);
      }
      const labels = await listLabels(
        context.db,
        input.workspaceId,
        input.teamId
      );
      return labels.filter(
        (row) => !row.teamId || canSeeTeam(context.access, row.teamId)
      );
    }),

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
      assertNotGuest(context.access);
      if (input.teamId) {
        assertTeamVisible(context.access, input.teamId);
      }
      const created = await createLabel(context.db, input);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "label.created",
        target: { type: "label", id: created.id, name: created.name },
      });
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
      assertNotGuest(context.access);
      await assertLabelVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.labelId
      );
      const updated = await updateLabel(context.db, input);
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "label.changed",
        target: { type: "label", id: updated.id, name: updated.name },
        data: { name: input.name, color: input.color },
      });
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
      assertNotGuest(context.access);
      await assertLabelVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.labelId
      );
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
        teamId: deleted.teamId,
      });
      await audit(context, {
        workspaceId: input.workspaceId,
        action: "label.deleted",
        target: { type: "label", id: deleted.id, name: deleted.name },
      });
      return { id: deleted.id };
    }),
};
