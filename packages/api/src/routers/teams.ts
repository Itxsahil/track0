import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
import { updateCycleSettings } from "../services/cycles";
import { createTeam, listStates, listTeams } from "../services/teams";

const workspaceId = z.string().min(1);

export const teamsRouter = {
  list: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => listTeams(context.db, input.workspaceId)),

  create: protectedProcedure
    .input(
      z.object({
        workspaceId,
        name: z.string().trim().min(1).max(80),
        key: z
          .string()
          .trim()
          .toUpperCase()
          .regex(
            /^[A-Z][A-Z0-9]{1,6}$/u,
            "2 to 7 letters or digits, starting with a letter"
          ),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const created = await createTeam(context.db, input);
      context.publish(input.workspaceId, {
        entity: "team",
        action: "created",
        id: created.id,
        actorId: context.session.user.id,
      });
      return created;
    }),

  states: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listStates(context.db, input.workspaceId, input.teamId)
    ),

  updateCycleSettings: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid(),
        cyclesEnabled: z.boolean().optional(),
        cycleDurationWeeks: z.int().min(1).max(8).optional(),
        upcomingCycleCount: z.int().min(0).max(6).optional(),
        firstCycleStartsAt: z.coerce.date().optional(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      const actorId = context.session.user.id;
      const result = await updateCycleSettings(context.db, input);
      context.publish(input.workspaceId, {
        entity: "team",
        action: "updated",
        id: result.team.id,
        actorId,
      });
      for (const id of result.createdCycleIds) {
        context.publish(input.workspaceId, {
          entity: "cycle",
          action: "created",
          id,
          actorId,
        });
      }
      return result.team;
    }),
};
