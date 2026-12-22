import { z } from "zod";
import type { TeamAccess } from "../access";
import { assertNotGuest, assertTeamVisible } from "../access";
import type { Context } from "../context";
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

/** Looks up the cycle and checks the caller can see its team. */
async function visibleCycle(
  context: Context & { access: TeamAccess },
  inWorkspace: string,
  id: string
) {
  const cycle = await getCycle(context.db, inWorkspace, id);
  assertTeamVisible(context.access, cycle.teamId);
  return cycle;
}

export const cyclesRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertTeamVisible(context.access, input.teamId);
      return listCycles(context.db, input.workspaceId, input.teamId);
    }),

  get: protectedProcedure
    .input(z.object({ workspaceId, cycleId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      visibleCycle(context, input.workspaceId, input.cycleId)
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
      assertNotGuest(context.access);
      assertTeamVisible(context.access, input.teamId);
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
      assertNotGuest(context.access);
      await visibleCycle(context, input.workspaceId, input.cycleId);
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
      assertNotGuest(context.access);
      const { teamId } = await visibleCycle(
        context,
        input.workspaceId,
        input.cycleId
      );
      const actorId = context.session.user.id;
      const deleted = await deleteCycle(context.db, { ...input, actorId });
      context.publish(input.workspaceId, {
        entity: "cycle",
        action: "deleted",
        id: deleted.id,
        actorId,
        teamId,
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
