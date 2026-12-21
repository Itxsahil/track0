import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  createCycle,
  deleteCycle,
  getCycle,
  listCycles,
  updateCycle,
} from "../services/cycles";

const workspaceId = z.string().min(1);
const cycleId = z.uuid();
const name = z.string().trim().max(80).nullable();
const instant = z.coerce.date();

export const cyclesRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listCycles(context.db, input.workspaceId, input.teamId)
    ),

  get: protectedProcedure
    .input(z.object({ workspaceId, cycleId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      getCycle(context.db, input.workspaceId, input.cycleId)
    ),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        name: name.optional(),
        startsAt: instant,
        endsAt: instant,
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const created = await createCycle(context.db, input);
      context.publish(input.workspaceId, {
        entity: "cycle",
        action: "created",
        id: created.id,
        actorId: context.session.user.id,
      });
      return created;
    }),

  update: protectedProcedure
    .input(
      z.object({
        workspaceId,
        cycleId,
        name: name.optional(),
        startsAt: instant.optional(),
        endsAt: instant.optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const updated = await updateCycle(context.db, input);
      context.publish(input.workspaceId, {
        entity: "cycle",
        action: "updated",
        id: updated.id,
        actorId: context.session.user.id,
      });
      return updated;
    }),

  delete: protectedProcedure
    .input(z.object({ workspaceId, cycleId }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const deleted = await deleteCycle(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "cycle",
        action: "deleted",
        id: deleted.id,
        actorId,
      });
      for (const issueId of deleted.issueIds) {
        context.publish(input.workspaceId, {
          entity: "issue",
          action: "updated",
          id: issueId,
          actorId,
        });
      }
      return deleted;
    }),
};
