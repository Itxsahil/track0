import { z } from "zod";

import { assertNotGuest, assertTeamVisible, visibleTeamIds } from "../access";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import { cycleBurndown, insightsOverview } from "../services/insights";

const workspaceId = z.string().min(1);

export const insightsRouter = {
  /**
   * Throughput and cycle time per week, work in progress and a per-person
   * table, for the teams the caller can see (or one of them). Not for
   * guests, who work on issues but don't see how the team performs.
   */
  overview: protectedProcedure
    .input(
      z.object({
        workspaceId,
        teamId: z.uuid().optional(),
        weeks: z.int().min(2).max(52).default(12),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) => {
      assertNotGuest(context.access);
      if (input.teamId) {
        assertTeamVisible(context.access, input.teamId);
      }
      return insightsOverview(context.db, {
        ...input,
        teamIds: visibleTeamIds(context.access),
      });
    }),

  /** Issues remaining in a cycle at the end of each day. */
  burndown: protectedProcedure
    .input(z.object({ workspaceId, cycleId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      assertNotGuest(context.access);
      const result = await cycleBurndown(context.db, input);
      assertTeamVisible(context.access, result.teamId);
      return result;
    }),
};
