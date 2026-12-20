import type { RouterClient } from "@orpc/server";

import { publicProcedure } from "../index";
import { issuesRouter } from "./issues";
import { teamsRouter } from "./teams";

export const appRouter = {
  healthCheck: publicProcedure.handler(() => "OK"),
  teams: teamsRouter,
  issues: issuesRouter,
};
export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
