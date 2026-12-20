import { z } from "zod";

import { protectedProcedure, requireWorkspaceMember } from "../index";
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
    .handler(({ context, input }) => createTeam(context.db, input)),

  states: protectedProcedure
    .input(z.object({ workspaceId, teamId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listStates(context.db, input.workspaceId, input.teamId)
    ),
};
